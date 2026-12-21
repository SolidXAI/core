import { MediaFilesInterceptor, MAX_MEDIA_FILES_PER_FIELD } from '../interceptors/media-files.interceptor';
import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, Res, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { AnyFilesInterceptor } from "@nestjs/platform-express";
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Auth } from 'src/decorators/auth.decorator';
import { AuthType } from 'src/enums/auth-type.enum';
import { CreateMediaDto } from 'src/dtos/create-media.dto';
import { SolidRequestContextDecorator } from 'src/decorators/solid-request-context.decorator';
import { SolidRequestContextDto } from 'src/dtos/solid-request-context.dto';
import { UpdateMediaDto } from 'src/dtos/update-media.dto';
import { MediaService } from 'src/services/media.service';
import { Response } from 'express';
import { EXTENSION_TO_MIME_TYPE, getLowercaseFileExtension, INLINE_SAFE_EXTENSIONS } from 'src/constants/media-file-types';
import { setFileDownloadHeaders } from 'src/helpers/file-download.helper';

import { ShowSoftDeleted } from '../enums/show-soft-deleted.enum';

@ApiTags('Solid Core')
@Controller('media')
// @UseGuards(ThrottlerGuard)
// @SkipThrottle({ short: true, login: true, burst: true, sustained: true }) //Skip all
export class MediaController {
  constructor(private readonly service: MediaService) {}

  @ApiBearerAuth("jwt")
  @Post()
  @UseInterceptors(AnyFilesInterceptor())
  create(@Body() createDto: CreateMediaDto, @UploadedFiles() files: Array<Express.Multer.File>, @SolidRequestContextDecorator() solidRequestContext: SolidRequestContextDto) {
    return this.service.create(createDto, files, solidRequestContext);
  }

  @ApiBearerAuth("jwt")
  @Post('/bulk')
  @UseInterceptors(AnyFilesInterceptor())
  insertMany(@Body() createDtos: CreateMediaDto[], @UploadedFiles() filesArray: Express.Multer.File[][] = [], @SolidRequestContextDecorator() solidRequestContext: SolidRequestContextDto) {
    return this.service.insertMany(createDtos, filesArray, solidRequestContext);
  }


  @ApiBearerAuth("jwt")
  @Put(':id')
  @UseInterceptors(AnyFilesInterceptor())
  update(@Param('id') id: number, @Body() updateDto: UpdateMediaDto, @UploadedFiles() files: Array<Express.Multer.File>, @SolidRequestContextDecorator() solidRequestContext: SolidRequestContextDto) {
    return this.service.update(id, updateDto, files, false, solidRequestContext);
  }

  @ApiBearerAuth("jwt")
  @Patch(':id')
  @UseInterceptors(AnyFilesInterceptor())
  partialUpdate(@Param('id') id: number, @Body() updateDto: UpdateMediaDto, @UploadedFiles() files: Array<Express.Multer.File>, @SolidRequestContextDecorator() solidRequestContext: SolidRequestContextDto) {
    return this.service.update(id, updateDto, files, true, solidRequestContext);
  }

  // @Public()
  // @SkipThrottle({ short: false, login: true, burst: true, sustained: true }) //Enable the short throttle only
  @ApiBearerAuth("jwt")
  @Post('/upload')
  @UseInterceptors(MediaFilesInterceptor([{ name: 'files', maxCount: MAX_MEDIA_FILES_PER_FIELD }]))
  upload(@UploadedFiles() files: Array<Express.Multer.File>, @Body() createDto: CreateMediaDto, @SolidRequestContextDecorator() solidRequestContext: SolidRequestContextDto) {
      // this.logger.log(`Creating a new model: ${JSON.stringify(createDto)}`);
      return this.service.upload(createDto, files, solidRequestContext);
  }


  @ApiBearerAuth("jwt")
  @Post('/bulk-recover')
  async recoverMany(@Body() ids: number[], @SolidRequestContextDecorator() solidRequestContext: SolidRequestContextDto) {
    return this.service.recoverMany(ids, solidRequestContext);
  }

  @ApiBearerAuth("jwt")
  @Get('/recover/:id')
  async recover(@Param('id') id: number, @SolidRequestContextDecorator() solidRequestContext: SolidRequestContextDto) {
    return this.service.recover(id, solidRequestContext);
  }
    
  @ApiBearerAuth("jwt")
  @ApiQuery({ name: 'showSoftDeleted', required: false, enum: ShowSoftDeleted })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'offset', required: false, type: Number })
  @ApiQuery({ name: 'fields', required: false, type: Array })
  @ApiQuery({ name: 'sort', required: false, type: Array }) 
  @ApiQuery({ name: 'groupBy', required: false, type: Array })
  @ApiQuery({ name: 'populate', required: false, type: Array })
  @ApiQuery({ name: 'populateMedia', required: false, type: Array })
  @ApiQuery({ name: 'filters', required: false, type: Array })
  @Get()
  async findMany(@Query() query: any, @SolidRequestContextDecorator() solidRequestContext: SolidRequestContextDto) {
    return this.service.find(query, solidRequestContext);
  }

  @Auth(AuthType.MediaSignedUrl)
  @ApiQuery({ name: 'token', required: true, type: String, description: "Short-lived signed token obtained from a private Media record's URL - not entered manually." })
  @ApiQuery({ name: 'disposition', required: false, enum: ['inline', 'attachment'], description: "'inline' (default) renders/previews in the browser, matching public media - it applies only to types safe to render inline (images, audio, video, pdf); anything else is always downloaded. Pass 'attachment' to force a browser download (e.g. from a download button)." })
  @Get(':id/download')
  async download(@Param('id') id: string, @Query('disposition') disposition: string, @Res() res: Response, @SolidRequestContextDecorator() solidRequestContext: SolidRequestContextDto) {
    const media = await this.service.findOne(+id, {}, solidRequestContext);
    const { stream, fileName, mimeType } = await this.service.fileDownloadStream(media);

    // Mirror the public media handler hardening: only a small allowlist of media
    // types is ever safe to render inline. Anything else is forced to download rather than be
    // displayed/executed, regardless of the mimetype the record was stored with - nosniff
    // alone would not help here, since it faithfully honours a declared text/html.
    const ext = getLowercaseFileExtension(fileName) ?? '';
    const isInlineSafe = INLINE_SAFE_EXTENSIONS.has(ext);
    const requestedInline = disposition !== 'attachment';

    // The served mimetype is derived from the extension rather than trusting the stored
    // mimeType (which is the client-declared Content-Type at upload time, and so is spoofable):
    // a file named logo.png could otherwise have been uploaded with Content-Type: image/svg+xml
    // and stored that way, which would bypass an extension-only check below.
    const effectiveMimeType = isInlineSafe ? (EXTENSION_TO_MIME_TYPE[ext] ?? mimeType) : 'application/octet-stream';

    setFileDownloadHeaders(res, {
      fileName,
      mimeType: effectiveMimeType,
      disposition: requestedInline && isInlineSafe ? 'inline' : 'attachment',
      crossOriginResourcePolicy: true,
    });

    // See the matching policy in public-media.middleware.ts: <img>/CSS never execute
    // svg script, but a direct navigation to this URL would, so pin it to a locked-down
    // document. Keyed on the extension (which now drives effectiveMimeType above too), not on
    // the stored mimeType, so the spoofed-Content-Type case above is covered as well.
    if (ext === 'svg') {
      res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox");
    }

    stream.pipe(res);
  }

  @ApiBearerAuth("jwt")
  @Get(':id')
  async findOne(@Param('id') id: string, @Query() query: any, @SolidRequestContextDecorator() solidRequestContext: SolidRequestContextDto) {
    return this.service.findOne(+id, query, solidRequestContext);
  }

  @ApiBearerAuth("jwt")
  @Delete('/bulk')
  async deleteMany(@Body() ids: number[], @SolidRequestContextDecorator() solidRequestContext: SolidRequestContextDto) {
    return this.service.deleteMany(ids, solidRequestContext);
  }

  @ApiBearerAuth("jwt")
  @Delete(':id')
  async delete(@Param('id') id: number, @SolidRequestContextDecorator() solidRequestContext: SolidRequestContextDto) {
    return this.service.delete(id, solidRequestContext);
  }


}
