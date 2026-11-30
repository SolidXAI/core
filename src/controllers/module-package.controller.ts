import {
    Controller,
    Get,
    Headers,
    Param,
    Post,
    Body,
    Query,
    Res,
    UploadedFiles,
    UseInterceptors,
} from '@nestjs/common';
import { AnyFilesInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { ConfirmModulePackageImportDto } from 'src/dtos/confirm-module-package-import.dto';
import { ExportModulePackageDto } from 'src/dtos/export-module-package.dto';
import { RunModulePackageBuildDto } from 'src/dtos/run-module-package-build.dto';
import { setFileDownloadHeaders } from 'src/helpers/file-download.helper';
import { RunModulePackageSeedDto } from 'src/dtos/run-module-package-seed.dto';
import { ValidateModulePackageImportDto } from 'src/dtos/validate-module-package-import.dto';
import { ModulePackageService } from 'src/services/module-package.service';

@Controller('module-packages')
@ApiTags('Solid Core')
export class ModulePackageController {
    constructor(
        private readonly modulePackageService: ModulePackageService,
    ) { }

    @ApiBearerAuth('jwt')
    @Post('import/validate')
    @UseInterceptors(AnyFilesInterceptor())
    async validateImportPackage(
        @UploadedFiles() files: Array<Express.Multer.File>,
        @Body() dto: ValidateModulePackageImportDto,
    ) {
        return this.modulePackageService.validateUpload(files?.[0], dto?.expectedModuleName);
    }

    @ApiBearerAuth('jwt')
    @Get('export/:moduleName')
    async exportModulePackage(
        @Param('moduleName') moduleName: string,
        @Res() res: Response,
    ) {
        const archive = await this.modulePackageService.exportModulePackage(moduleName);
        setFileDownloadHeaders(res, { fileName: archive.fileName, mimeType: archive.mimeType });
        res.sendFile(archive.filePath);
    }

    @ApiBearerAuth('jwt')
    @Post('export/:moduleName')
    async exportModulePackageWithVersion(
        @Param('moduleName') moduleName: string,
        @Body() dto: ExportModulePackageDto,
        @Res() res: Response,
    ) {
        const archive = await this.modulePackageService.exportModulePackage(moduleName, dto);
        setFileDownloadHeaders(res, { fileName: archive.fileName, mimeType: archive.mimeType });
        res.sendFile(archive.filePath);
    }

    @ApiBearerAuth('jwt')
    @Get('import/resumable/latest')
    async getLatestResumableImport() {
        return this.modulePackageService.getLatestResumableImport();
    }

    @ApiBearerAuth('jwt')
    @Get('backups/latest')
    async getLatestBackup(
        @Query('moduleName') moduleName: string,
    ) {
        return this.modulePackageService.getLatestBackup(moduleName);
    }

    @ApiBearerAuth('jwt')
    @Post('runtime/clear')
    async clearPackageRuntime() {
        return this.modulePackageService.clearPackageRuntime();
    }

    @ApiBearerAuth('jwt')
    @Post('import/:id/confirm')
    async confirmImport(
        @Param('id') id: string,
        @Body() dto: ConfirmModulePackageImportDto,
    ) {
        return this.modulePackageService.confirmImport(id, dto);
    }

    @ApiBearerAuth('jwt')
    @Post('import/:id/restore')
    async restoreBackup(
        @Param('id') id: string,
    ) {
        return this.modulePackageService.restoreBackup(id);
    }

    @ApiBearerAuth('jwt')
    @Post('import/:id/dismiss')
    async dismissImport(
        @Param('id') id: string,
    ) {
        return this.modulePackageService.dismissImport(id);
    }

    @ApiBearerAuth('jwt')
    @Get('import/:id/status')
    async getImportStatus(
        @Param('id') id: string,
    ) {
        return this.modulePackageService.getStatus(id);
    }

    @ApiBearerAuth('jwt')
    @Post('import/:id/build')
    async runBuild(
        @Param('id') id: string,
        @Body() dto: RunModulePackageBuildDto,
    ) {
        return this.modulePackageService.runBuild(id, dto);
    }

    @ApiBearerAuth('jwt')
    @Post('import/:id/seed')
    async runSeed(
        @Param('id') id: string,
        @Body() dto: RunModulePackageSeedDto,
        @Headers('authorization') authorization?: string,
    ) {
        return this.modulePackageService.runSeed(id, dto, authorization);
    }
}
