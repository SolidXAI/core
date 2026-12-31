import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { ScheduledJobSubscriber } from './scheduled-job.subscriber';

describe('ScheduledJobSubscriber', () => {
    const authoredJob = {
        scheduleName: 'Sync Job', isActive: true, frequency: 'Daily', startTime: '01:30:00', endTime: null,
        startDate: null, endDate: null, dayOfMonth: null, dayOfWeek: null, job: 'SyncJob',
        moduleUserKey: 'peoples', cronExpression: null,
    };
    // The database reads startTime back an hour ahead of what was written.
    const databaseJob = { ...authoredJob, id: 1, startTime: '02:30:00', module: { id: 9, name: 'peoples' } };
    const originalCliRunning = process.env.SOLID_CLI_RUNNING;
    let directory: string;
    let file: string;
    let original: string;
    let subscriber: ScheduledJobSubscriber;

    const queryRunner = { manager: { findOne: async () => databaseJob } };
    const updateEvent = (entity: object, columns: string[]) => ({
        entity: { ...databaseJob, ...entity }, databaseEntity: databaseJob, queryRunner,
        updatedColumns: columns.map((propertyName) => ({ propertyName })), updatedRelations: [],
    }) as any;
    const readJobs = async () => JSON.parse(await fs.readFile(file, 'utf8')).scheduledJobs;

    beforeEach(async () => {
        delete process.env.SOLID_CLI_RUNNING;
        directory = await fs.mkdtemp(path.join(os.tmpdir(), 'scheduled-job-'));
        file = path.join(directory, 'metadata.json');
        original = JSON.stringify({ scheduledJobs: [authoredJob] });
        await fs.writeFile(file, original);
        const helper = {
            getModuleMetadataFilePath: async () => file,
            getModuleMetadataConfiguration: async () => JSON.parse(await fs.readFile(file, 'utf8')),
        };
        const repo = {
            toDto: async ({ id, module, ...job }: any) => ({
                ...job, moduleId: module.id, moduleUserKey: module.name, lastRunAt: new Date(), nextRunAt: new Date(),
            }),
        };
        subscriber = new ScheduledJobSubscriber({ subscribers: [] } as any, helper as any, repo as any);
    });

    afterEach(async () => {
        if (originalCliRunning === undefined) delete process.env.SOLID_CLI_RUNNING;
        else process.env.SOLID_CLI_RUNNING = originalCliRunning;
        await fs.rm(directory, { recursive: true, force: true });
    });

    it('leaves the file untouched when a run only changes transactional columns', async () => {
        await subscriber.afterUpdate(updateEvent({}, ['createdAt', 'updatedAt', 'updatedBy', 'publishedAt', 'lastRunAt', 'nextRunAt']));
        expect(await fs.readFile(file, 'utf8')).toBe(original);
    });

    it('leaves the file untouched while seeding', async () => {
        process.env.SOLID_CLI_RUNNING = 'true';
        await subscriber.afterUpdate(updateEvent({ startTime: '01:30:00' }, ['startTime']));
        expect(await fs.readFile(file, 'utf8')).toBe(original);
    });

    it('syncs only the changed configuration fields', async () => {
        await subscriber.afterUpdate(updateEvent({ frequency: 'Weekly' }, ['createdAt', 'frequency', 'lastRunAt']));
        expect(await readJobs()).toEqual([{ ...authoredJob, frequency: 'Weekly' }]);
    });

    it.each(['05:00:00', new Date(2026, 11, 31, 5, 0, 0)])('syncs the start time that was saved (%s)', async (startTime) => {
        await subscriber.afterUpdate(updateEvent({ startTime }, ['startTime']));
        expect(await readJobs()).toEqual([{ ...authoredJob, startTime: '05:00:00' }]);
    });

    it('renames the existing entry', async () => {
        await subscriber.afterUpdate(updateEvent({ scheduleName: 'Renamed' }, ['scheduleName']));
        expect(await readJobs()).toEqual([{ ...authoredJob, scheduleName: 'Renamed' }]);
    });

    it('adds inserted jobs without transactional fields', async () => {
        await fs.writeFile(file, JSON.stringify({}));
        await subscriber.afterInsert({ entity: { ...databaseJob, startTime: '01:30:00' }, queryRunner } as any);
        expect(await readJobs()).toEqual([authoredJob]);
    });
});
