import {
  BadRequestException,
  CallHandler,
  ExecutionContext,
  Inject,
  Logger,
  NestInterceptor,
  Optional,
  Type,
  mixin,
} from "@nestjs/common";
import { FileFieldsInterceptor } from "@nestjs/platform-express";
import {
  MulterField,
  MulterOptions,
} from "@nestjs/platform-express/multer/interfaces/multer-options.interface";
import { unlink } from "fs/promises";
import { Observable, catchError, concatMap, defer, finalize } from "rxjs";

// Finite request-level admission limit; field validation still applies after parsing.
export const MAX_MEDIA_FILES_PER_FIELD = 20;

/** Fixed multipart fields; no model metadata lookup is performed. */
export function MediaFilesInterceptor(
  fields: MulterField[],
): Type<NestInterceptor> {
  class MediaFiles implements NestInterceptor {
    private readonly logger = new Logger(MediaFiles.name);

    constructor(
      @Optional()
      @Inject("MULTER_MODULE_OPTIONS")
      private readonly options: MulterOptions = {},
    ) {}

    async intercept(
      context: ExecutionContext,
      next: CallHandler,
    ): Promise<Observable<any>> {
      const request = context.switchToHttp().getRequest();
      // JSON requests do not need multipart parsing.
      if (!request.is("multipart/form-data")) return next.handle();

      // Nest/Multer rejects unknown fields before invoking the storage engine and
      // removes earlier files if a later multipart part fails admission.
      const Parser = FileFieldsInterceptor(fields);
      const parser = new Parser(this.options);
      try {
        return await parser.intercept(context, {
          handle: () => {
            // Preserve the flat UploadedFiles contract used by MediaService.upload.
            const files = Object.values(
              request.files ?? {},
            ).flat() as Express.Multer.File[];
            request.files = files;
            let cleanupPromise: Promise<void> | undefined;
            const cleanup = () =>
              (cleanupPromise ??= Promise.all(
                files.map(async (file) => {
                  if (!file.path) return;
                  try {
                    await unlink(file.path);
                  } catch (error: any) {
                    // Successfully promoted files have already left temporary storage.
                    if (error.code !== "ENOENT")
                      this.logger.warn(
                        `Could not remove temporary upload: ${error.message}`,
                      );
                  }
                }),
              ).then(() => undefined));

            return defer(() => next.handle()).pipe(
              concatMap(async (value) => {
                await cleanup();
                return value;
              }),
              catchError(async (error) => {
                await cleanup();
                throw error;
              }),
              finalize(() => {
                void cleanup();
              }),
            );
          },
        });
      } catch (error: any) {
        // Nest 10 translates Multer errors by message, but newer Multer versions
        // changed this message. Use its stable code so admission failures stay 400.
        if (error.code === "LIMIT_UNEXPECTED_FILE") {
          throw new BadRequestException(
            "Unexpected file field or file count exceeded",
          );
        }
        throw error;
      }
    }
  }
  return mixin(MediaFiles);
}
