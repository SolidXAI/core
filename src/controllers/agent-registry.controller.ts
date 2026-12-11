import { Controller, Post, Body, Param, UploadedFiles, UseInterceptors, Put, Get, Query, Delete, Patch, ParseIntPipe } from '@nestjs/common';
import { AnyFilesInterceptor } from "@nestjs/platform-express";
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import { SolidRequestContextDecorator } from '../decorators/solid-request-context.decorator';
import { SolidRequestContextDto } from '../dtos/solid-request-context.dto';
import { AgentRegistryService } from '../services/agent-registry.service';
import { CreateAgentRegistryDto } from '../dtos/create-agent-registry.dto';
import { UpdateAgentRegistryDto } from '../dtos/update-agent-registry.dto';
import { ActivateAgentRegistryDto } from '../dtos/activate-agent-registry.dto';
import { UpdateAgentDeploymentDto } from '../dtos/update-agent-deployment.dto';
import { RestoreAgentConfigVersionDto } from '../dtos/restore-agent-config-version.dto';
import { UpdateAgentLinksDto } from '../dtos/update-agent-links.dto';
import { SaveAgentDraftDto } from '../dtos/save-agent-draft.dto';
import { SetAgentEnabledDto } from '../dtos/set-agent-enabled.dto';
import { CreateAgentFromTemplateDto } from '../dtos/create-agent-from-template.dto';
import { ShowSoftDeleted } from '../enums/show-soft-deleted.enum';

@ApiTags('Agent Hub')
@Controller('agent-registry')
export class AgentRegistryController {
  constructor(private readonly service: AgentRegistryService) {}

  @ApiBearerAuth("jwt")
  @Post()
  @UseInterceptors(AnyFilesInterceptor())
  create(@Body() createDto: CreateAgentRegistryDto, @UploadedFiles() files: Array<Express.Multer.File>, @SolidRequestContextDecorator() solidRequestContext: SolidRequestContextDto) {
    return this.service.create(createDto, files, solidRequestContext);
  }

  @ApiBearerAuth("jwt")
  @Post('/bulk')
  @UseInterceptors(AnyFilesInterceptor())
  insertMany(@Body() createDtos: CreateAgentRegistryDto[], @UploadedFiles() filesArray: Express.Multer.File[][] = [], @SolidRequestContextDecorator() solidRequestContext: SolidRequestContextDto) {
    return this.service.insertMany(createDtos, filesArray, solidRequestContext);
  }


  @ApiBearerAuth("jwt")
  @Put(':id')
  @UseInterceptors(AnyFilesInterceptor())
  update(@Param('id') id: number, @Body() updateDto: UpdateAgentRegistryDto, @UploadedFiles() files: Array<Express.Multer.File>, @SolidRequestContextDecorator() solidRequestContext: SolidRequestContextDto) {
    return this.service.update(id, updateDto, files, false, solidRequestContext);
  }

  @ApiBearerAuth("jwt")
  @Patch(':id')
  @UseInterceptors(AnyFilesInterceptor())
  partialUpdate(@Param('id') id: number, @Body() updateDto: UpdateAgentRegistryDto, @UploadedFiles() files: Array<Express.Multer.File>, @SolidRequestContextDecorator() solidRequestContext: SolidRequestContextDto) {
    return this.service.update(id, updateDto, files, true, solidRequestContext);
  }

  @ApiBearerAuth("jwt")
  @Patch(':id/deployment')
  updateDeployment(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateAgentDeploymentDto) {
    return this.service.updateDeployment(id, dto);
  }

  // Publishes the draft as a new version. Kept as "activate" for existing clients.
  @ApiBearerAuth("jwt")
  @Post(':id/activate')
  activate(@Param('id') id: number, @Body() dto: ActivateAgentRegistryDto) {
    return this.service.activate(id, dto);
  }

  @ApiBearerAuth("jwt")
  @Post(':id/publish')
  publish(@Param('id', ParseIntPipe) id: number, @Body() dto: ActivateAgentRegistryDto) {
    return this.service.activate(id, dto);
  }

  @ApiBearerAuth("jwt")
  @Post('/draft')
  createDraft(@Body() dto: SaveAgentDraftDto, @SolidRequestContextDecorator() solidRequestContext: SolidRequestContextDto) {
    return this.service.saveDraft(null, dto, solidRequestContext);
  }

  @ApiBearerAuth("jwt")
  @Put(':id/draft')
  saveDraft(@Param('id', ParseIntPipe) id: number, @Body() dto: SaveAgentDraftDto, @SolidRequestContextDecorator() solidRequestContext: SolidRequestContextDto) {
    return this.service.saveDraft(id, dto, solidRequestContext);
  }

  @ApiBearerAuth("jwt")
  @Put(':id/links')
  replaceLinks(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateAgentLinksDto) {
    return this.service.replaceLinks(id, dto);
  }

  @ApiBearerAuth("jwt")
  @Put(':id/enabled')
  setEnabled(@Param('id', ParseIntPipe) id: number, @Body() dto: SetAgentEnabledDto) {
    return this.service.setEnabled(id, dto.enabled);
  }

  @ApiBearerAuth("jwt")
  @Get('/templates')
  listTemplates() {
    return this.service.listTemplates();
  }

  @ApiBearerAuth("jwt")
  @Post('/from-template')
  createFromTemplate(@Body() dto: CreateAgentFromTemplateDto, @SolidRequestContextDecorator() solidRequestContext: SolidRequestContextDto) {
    return this.service.createFromTemplate(dto, solidRequestContext);
  }

  @ApiBearerAuth("jwt")
  @Get('/model-providers')
  modelProviders() {
    return this.service.modelProviders();
  }

  @ApiBearerAuth("jwt")
  @Get(':id/publish-state')
  publishState(@Param('id', ParseIntPipe) id: number) {
    return this.service.publishState(id);
  }

  @ApiBearerAuth("jwt")
  @Post(':id/versions/:versionId/restore')
  restoreVersion(@Param('id', ParseIntPipe) id: number, @Param('versionId', ParseIntPipe) versionId: number,
    @Body() dto: RestoreAgentConfigVersionDto) {
    return this.service.restoreVersion(id, versionId, dto);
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
