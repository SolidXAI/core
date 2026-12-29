import { Inject, Injectable, Logger } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';

import { QueueMessage } from 'src/interfaces/mq';
import testRunQueueConfig from './test-run-queue-options-database';
import { MqMessageService } from '../../services/mq-message.service';
import { MqMessageQueueService } from '../../services/mq-message-queue.service';
import { QueuesModuleOptions } from "../../interfaces";
import { DatabaseSubscriber } from 'src/services/queues/database-subscriber.service';
import { PollerService } from 'src/services/poller.service';
import { toMobileAdapterOptions } from '../../testing/adapters/mobile/run-options';
import { runFromMetadata } from '../../testing/runner/run-from-metadata';
import { registerRunCancellation, releaseRunCancellation } from '../../testing/runner/run-cancellation';
import { resolveRunRetries } from '../../testing/runner/resolve-retries';
import { getRunFrameSink } from '../../testing/runner/run-live-frames';
import { readScenarioFiles, readScenariosFile } from '../../testing/runner/read-scenarios-file';
import {
  LifecycleWebhookReporter,
  WebhookPostFn,
} from '../../testing/reporter/lifecycle-webhook-reporter';
import { FileServiceArtifactSink } from '../../testing/reporter/file-service-artifact-sink';
import { FILE_SERVICE, IFileService } from '../../services/file/file-service.interface';
import { FILE_STORAGE_PATH_BUILDER, IStoragePathBuilder } from '../../services/file/storage-path-builder';
import { TestRunJobPayload } from '../../dtos/test-run-request.dto';
import { SecretService } from '../../services/secret.service';
import { resolveWithAliases } from '../../testing/secret-aliases';

/**
 * Executes a queued test run on the worker tier (QUEUES_SERVICE_ROLE=subscriber).
 * Resolves scenarios from `scenarioPaths` (one file per scenario) or `scenariosPath` (read from disk here, at execution time —
 * the worker shares the filesystem with the caller) or from inline `scenarios`, then
 * runs them via {@link runFromMetadata} with a {@link LifecycleWebhookReporter} that
 * streams run.start → scenario.* → run.end to the caller's webhookUrl. A failing TEST
 * is NOT a failing JOB: failures (including an unreadable scenario file) are reported
 * over the webhook (run.end ok:false) and the job still completes, so the queue does
 * not retry a deterministically-failing test run.
 */
@Injectable()
export class TestRunQueueSubscriberDatabase extends DatabaseSubscriber<TestRunJobPayload> {
    private readonly testRunLogger = new Logger(TestRunQueueSubscriberDatabase.name);

    constructor(
        readonly mqMessageService: MqMessageService,
        readonly mqMessageQueueService: MqMessageQueueService,
        readonly poller: PollerService,
        private readonly httpService: HttpService,
        @Inject(FILE_SERVICE) private readonly fileService: IFileService,
        @Inject(FILE_STORAGE_PATH_BUILDER) private readonly pathBuilder: IStoragePathBuilder,
        private readonly secretService: SecretService,
    ) {
        super(mqMessageService, mqMessageQueueService, poller);
    }

    options(): QueuesModuleOptions {
        return {
            ...testRunQueueConfig
        }
    }

    async subscribe(message: QueueMessage<TestRunJobPayload>) {
        const p = message.payload;
        this.testRunLogger.debug(`Starting test run ${p.runId} (externalRunId=${p.externalRunId})`);

        const post: WebhookPostFn = async (url, body, opts) => {
            const res = await this.httpService.axiosRef.post(url, body, {
                headers: { 'Content-Type': 'application/json', ...(opts.headers ?? {}) },
                timeout: opts.timeoutMs ?? 10_000,
                validateStatus: () => true,
            });
            return { ok: res.status >= 200 && res.status < 300, status: res.status };
        };

        // Persist binary artifacts (screenshots, whole-run video) to shared storage via the
        // core FILE_SERVICE (disk by default, S3 when DEFAULT_FILE_SERVICE=s3) instead of
        // shipping them inline / storing blobs in the DB. They go where SolidX keeps its media
        // (the path builder resolves the configured media folder or bucket), not into the working directory.
        const artifactSink = new FileServiceArtifactSink(this.fileService, { prefix: 'testing-hub', pathBuilder: this.pathBuilder });

        const reporter = new LifecycleWebhookReporter({
            webhookUrl: p.webhookUrl,
            runName: p.externalRunId ?? p.runId,
            externalRunId: p.externalRunId,
            runId: p.runId,
            // Per-run token (set by TestHub) so its ingest endpoint can reject forged events.
            headers: p.webhookHeaders,
            post,
            artifactSink,
        });

        let scenarios = p.scenarios;
        let data = p.data;
        let setups = p.setups;
        const scenarioPaths = Array.isArray(p.scenarioPaths) && p.scenarioPaths.length ? p.scenarioPaths : null;
        if (scenarioPaths || p.scenariosPath) {
            const source = scenarioPaths ? `${scenarioPaths.length} scenario file(s)` : p.scenariosPath;
            const read = scenarioPaths ? readScenarioFiles(scenarioPaths) : readScenariosFile(p.scenariosPath);
            if (!read.ok) {
                const reason = scenarioPaths
                    ? `Scenario file unreadable (${read.error})`
                    : `Scenario file unreadable: ${p.scenariosPath} (${read.error})`;
                this.testRunLogger.warn(`Test run ${p.runId} — ${reason}`);
                reporter.onRunStart({ total: 0, startedAt: new Date().toISOString(), scenarioIds: [] });
                await reporter.flushPending(1, reason);
                return { runId: p.runId, exitCode: 1 };
            }
            scenarios = read.scenarios;
            data = read.data ?? data;
            // A payload without setups takes the ones from the scenarios file, if it has any.
            setups = p.setups ?? read.setups;
            this.testRunLogger.debug(`Test run ${p.runId} loaded ${scenarios.length} scenario(s) from ${source}`);
        }

        let exitCode = 0;
        // Why the run ended early, when it did. A failed scenario is reported by its own events, but a refusal before any
        // scenario starts (a device that is not ready, a scenario that cannot run on it) has no scenario to carry the
        // reason, so it goes out on run.end.
        let failureReason: string | undefined;
        // A caller that knows this run by its externalRunId can cancel it (POST /test-runs/cancel).
        const cancelKey = p.externalRunId ? String(p.externalRunId) : undefined;
        const signal = cancelKey ? registerRunCancellation(cancelKey) : undefined;
        try {
            await runFromMetadata({
                signal,
                scenarios,
                data,
                setups,
                order: p.order,
                shuffleSeed: p.shuffleSeed,
                applicationKey: p.applicationKey,
                includeTags: p.includeTags,
                scenarioIds: p.scenarioIds,
                skipScenarioIds: p.skipScenarioIds,
                reporter,
                env: p.variables,
                api: { baseUrl: p.baseUrl },
                ui: { baseUrl: p.uiBaseUrl, headless: p.headless ?? true, capture: p.capture, recordVideo: p.recordVideo ?? true, healing: p.healing, viewport: p.viewport, liveFrames: cancelKey ? getRunFrameSink(cancelKey) : undefined },
                mobile: p.mobile ? toMobileAdapterOptions(p.mobile, { recordVideo: p.recordVideo, capture: p.capture, healing: p.healing }) : undefined,
                options: { printApiLogs: p.printApiLogs ?? true },
                failFast: p.failFast,
                defaults: { retries: resolveRunRetries(p.retries), retriesOverride: p.retries !== undefined && p.retries !== null && (p.retries as unknown) !== '' },
                keepVideo: p.keepVideo,
                externalRunId: p.externalRunId,
                resolveSecrets: (keys) => resolveWithAliases(keys, p.secretAliases, (names) => this.secretService.resolveAvailable(names)),
            });
        } catch (err: any) {
            // A failed scenario is surfaced via the run.end webhook, not as a job failure.
            exitCode = 1;
            failureReason = String(err?.message ?? err);
            this.testRunLogger.warn(`Test run ${p.runId} completed with failures: ${failureReason}`);
        } finally {
            if (cancelKey) releaseRunCancellation(cancelKey);
            await reporter.flushPending(exitCode, failureReason);
        }

        return { runId: p.runId, exitCode };
    }
}
