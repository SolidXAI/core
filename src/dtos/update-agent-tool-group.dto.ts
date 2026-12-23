import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsInt, IsJSON, IsNotEmpty, IsOptional, IsString, ValidateNested } from 'class-validator';
import { UpdateAgentToolCategoryDto } from './update-agent-tool-category.dto';
import { UpdateAgentToolRegistryDto } from './update-agent-tool-registry.dto';

export class UpdateAgentToolGroupDto {
    @IsOptional()
    @IsInt()
    id: number;

    @IsOptional()
    @IsNotEmpty()
    @IsString()
    @ApiProperty({ required: false })
    name: string;

    @IsOptional()
    @IsNotEmpty()
    @IsString()
    @ApiProperty({ required: false })
    title: string;

    @IsOptional()
    @IsString()
    @ApiProperty({ required: false })
    description: string;

    @IsOptional()
    @IsString()
    @ApiProperty({ required: false })
    iconName: string;

    @IsOptional()
    @IsJSON()
    @ApiProperty({ required: false })
    configurationSchema: any;

    @IsOptional()
    @IsJSON()
    @ApiProperty({ required: false })
    configurationValues: any;

    @IsOptional()
    @IsString()
    @ApiProperty({ required: false, nullable: true, description: 'Agent chat session in which SolidX Native works on this group.' })
    proposalSessionId?: string | null;

    @IsOptional()
    @IsInt()
    @ApiProperty({ required: false })
    moduleId: number;

    @IsOptional()
    @IsString()
    @ApiProperty({ required: false })
    moduleUserKey: string;

    @IsOptional()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => UpdateAgentToolCategoryDto)
    @ApiProperty({ required: false })
    categories: UpdateAgentToolCategoryDto[];

    @IsOptional()
    @IsArray()
    @Type(() => Number)
    @IsInt({ each: true })
    @ApiProperty({ required: false })
    categoriesIds: number[];

    @IsOptional()
    @IsString()
    @ApiProperty({ required: false })
    categoriesCommand: string;

    @IsOptional()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => UpdateAgentToolRegistryDto)
    @ApiProperty({ required: false })
    tools: UpdateAgentToolRegistryDto[];

    @IsOptional()
    @IsArray()
    @Type(() => Number)
    @IsInt({ each: true })
    @ApiProperty({ required: false })
    toolsIds: number[];

    @IsOptional()
    @IsString()
    @ApiProperty({ required: false })
    toolsCommand: string;
}
