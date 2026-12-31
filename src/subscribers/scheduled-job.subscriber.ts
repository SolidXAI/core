import { Injectable, Logger } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import * as fs from "fs/promises";
import { CreateScheduledJobDto } from "src/dtos/create-scheduled-job.dto";
import { ModuleMetadata } from "src/entities/module-metadata.entity";
import { ScheduledJob } from "src/entities/scheduled-job.entity";
import { ModuleMetadataHelperService } from "src/helpers/module-metadata-helper.service";
import { ScheduledJobRepository } from "src/repository/scheduled-job.repository";
import {
  DataSource,
  EntityManager,
  EntitySubscriberInterface,
  InsertEvent,
  RemoveEvent,
  UpdateEvent,
} from "typeorm";
import { DateUtils } from "typeorm/util/DateUtils";

/**
 * The only ScheduledJob columns that are configuration and belong in the module metadata JSON.
 * Everything else (lastRunAt, nextRunAt, audit and versioning columns) is transactional and is never synced.
 *
 * This is deliberately an allow-list: TypeORM reports columns with a Date-returning transformer
 * (e.g. createdAt) as changed on every save, so an ignore-list lets routine scheduler runs through.
 */
const SYNCED_FIELDS = [
  "scheduleName",
  "isActive",
  "frequency",
  "startTime",
  "endTime",
  "startDate",
  "endDate",
  "dayOfMonth",
  "dayOfWeek",
  "job",
  "cronExpression",
] as const satisfies ReadonlyArray<keyof ScheduledJob & keyof CreateScheduledJobDto>;

type SyncedField = (typeof SYNCED_FIELDS)[number];

@Injectable()
export class ScheduledJobSubscriber
  implements EntitySubscriberInterface<ScheduledJob> {
  private readonly logger = new Logger(ScheduledJobSubscriber.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly moduleMetadataHelperService: ModuleMetadataHelperService,
    private readonly scheduledJobRepo: ScheduledJobRepository
  ) {
    this.dataSource.subscribers.push(this);
  }

  listenTo() {
    return ScheduledJob;
  }

  /** Seeding copies the metadata JSON into the database, so CLI runs must not write back to the JSON. */
  private isCliRunning(): boolean {
    return process.env.SOLID_CLI_RUNNING === "true";
  }

  async afterInsert(event: InsertEvent<ScheduledJob>) {
    if (this.isCliRunning()) return;
    if (!event.entity) {
      this.logger.debug('No schedule Job entity found in the  afterInsert method');
      return;
    }
    await this.updateMetadata(event.entity, event.entity, SYNCED_FIELDS, event.queryRunner.manager);
  }

  async afterUpdate(event: UpdateEvent<ScheduledJob>) {
    if (this.isCliRunning()) return;
    if (!event.databaseEntity) {
      this.logger.debug('No schedule Job entity found in the  afterUpdate method');
      return;
    }

    const changedColumns = new Set((event.updatedColumns ?? []).map((c) => c.propertyName));
    const changedFields = SYNCED_FIELDS.filter((field) => changedColumns.has(field));
    const moduleChanged = (event.updatedRelations ?? []).some((r) => r.propertyName === "module");

    if (changedFields.length === 0 && !moduleChanged) {
      this.logger.debug(`Skipping metadata update for ScheduledJob#${event.databaseEntity.id}; no configuration fields changed`);
      return;
    }

    await this.updateMetadata(event.databaseEntity, event.entity, changedFields, event.queryRunner.manager);
  }

  async afterRemove(event: RemoveEvent<ScheduledJob>) {
    if (this.isCliRunning()) return;
    await this.removeMetadata(event);
  }

  private async removeMetadata(event: RemoveEvent<ScheduledJob>) {
    const jobEntity = event.entity;
    const moduleMetadata = jobEntity?.module;

    if (!moduleMetadata) {
      this.logger.error(
        `Module metadata not found for scheduled job with ID ${jobEntity?.id}`
      );
      return;
    }

    const moduleMetadataRepo = this.dataSource.getRepository(ModuleMetadata);
    const populatedModuleMetadata = await moduleMetadataRepo.findOne({
      where: { id: moduleMetadata.id },
    });

    if (!populatedModuleMetadata) {
      this.logger.error(
        `Could not find ModuleMetadata with ID ${moduleMetadata.id}`
      );
      return;
    }
    const filePath =
      await this.moduleMetadataHelperService.getModuleMetadataFilePath(
        populatedModuleMetadata.name
      );
    try {
      await fs.access(filePath);
    } catch {
      this.logger.error(`Metadata file not found: ${filePath}`);
      return;
    }
    const metaData =
      await this.moduleMetadataHelperService.getModuleMetadataConfiguration(
        filePath
      );
    // Remove, update or insert logic
    const jobName = jobEntity.scheduleName;
    const existingIndex = metaData.scheduledJobs.findIndex(
      (job) => job.scheduleName === jobName
    );
    if (existingIndex !== -1) {
      metaData.scheduledJobs.splice(existingIndex, 1);
      this.logger.log(`Removed scheduled job ${jobName} from metadata`);
    }
    const updatedContent = JSON.stringify(metaData, null, 2);
    await fs.writeFile(filePath, updatedContent);
    this.logger.log(`Updated scheduledJobs in ${filePath}`);
  }

  /** Matches how the value is represented in the metadata JSON. */
  private toMetadataValue(field: SyncedField, value: any): any {
    if (field === "startTime" || field === "endTime") return DateUtils.mixedDateToTimeString(value);
    if (field === "startDate" || field === "endDate") return DateUtils.mixedDateToDateString(value);
    return value;
  }

  /**
   * @param jobEntity the job as currently known to the metadata file (i.e. before a rename)
   * @param savedEntity the entity passed to save, holding the new values
   * @param changedFields the configuration fields to sync
   */
  private async updateMetadata(
    jobEntity: ScheduledJob,
    savedEntity: Partial<ScheduledJob> | undefined,
    changedFields: ReadonlyArray<SyncedField>,
    entityManager: EntityManager,
  ) {
    // populate the job with its relation
    const populatedScheduleJob = await entityManager.findOne(ScheduledJob, {
      where: { id: jobEntity.id },
      relations: ['module'],
    });

    if (!populatedScheduleJob) {
      throw new Error(`ScheduleJob not found for id ${jobEntity.id}`);
    }
    const filePath =
      await this.moduleMetadataHelperService.getModuleMetadataFilePath(
        populatedScheduleJob.module?.name
      );

    try {
      await fs.access(filePath);
    } catch {
      this.logger.error(`Metadata file not found: ${filePath}`);
      return;
    }

    const metaData =
      await this.moduleMetadataHelperService.getModuleMetadataConfiguration(
        filePath
      );

    // Ensure scheduledJobs exists
    if (!metaData.scheduledJobs) {
      metaData.scheduledJobs = [];
    }

    // Remove, update or insert logic
    const jobName = jobEntity.scheduleName;
    const existingIndex = metaData.scheduledJobs.findIndex(
      (job) => job.scheduleName === jobName
    );
    // Insert or update job in metadata
    const jobDto: CreateScheduledJobDto = await this.scheduledJobRepo.toDto(populatedScheduleJob as ScheduledJob);
    // Strip out bookkeeping/runtime fields before persisting to metadata JSON.
    const {
      moduleId,
      lastRunAt,
      nextRunAt,
      ...dtoToWrite
    } = jobDto;
    // Take changed values from the saved entity rather than the re-read row: SQL Server "time" columns
    // do not round-trip in timezones whose 1970 UTC offset differs from today's (e.g. Europe/London).
    const changes: Record<string, any> = { moduleUserKey: dtoToWrite.moduleUserKey };
    for (const field of changedFields) {
      const savedValue = savedEntity?.[field];
      changes[field] = savedValue === undefined ? dtoToWrite[field] : this.toMetadataValue(field, savedValue);
    }

    if (existingIndex !== -1) {
      // Only touch what changed, so unrelated values in the file are left as authored.
      const existingJob = metaData.scheduledJobs[existingIndex];
      const updatedJob = { ...existingJob, ...changes };
      if (JSON.stringify(updatedJob) === JSON.stringify(existingJob)) {
        this.logger.debug(`Scheduled job ${jobName} is already up to date in metadata`);
        return;
      }
      metaData.scheduledJobs[existingIndex] = updatedJob;
      this.logger.log(`Updated scheduled job ${jobName} in metadata`);
    } else {
      metaData.scheduledJobs.push({ ...dtoToWrite, ...changes });
      this.logger.log(`Added scheduled job ${jobName} to metadata`);
    }

    const updatedContent = JSON.stringify(metaData, null, 2);
    await fs.writeFile(filePath, updatedContent);
    this.logger.log(`Updated scheduledJobs in ${filePath}`);
  }
}
