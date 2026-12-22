import { BadRequestException } from "@nestjs/common";
import { isDangerousMediaFile } from "src/constants/media-file-types";

/**
 * Multer fileFilter that rejects dangerous uploads before any bytes reach the temp upload
 * folder. The downstream isDangerousMediaFile checks (media field manager, chatter, settings,
 * module metadata) stay in place as defence in depth.
 */
export function dangerousMediaUploadFileFilter(
  _req: any,
  file: Express.Multer.File,
  cb: (error: Error | null, acceptFile: boolean) => void,
): void {
  if (isDangerousMediaFile(file)) {
    cb(new BadRequestException("Dangerous file types are not allowed."), false);
    return;
  }
  cb(null, true);
}
