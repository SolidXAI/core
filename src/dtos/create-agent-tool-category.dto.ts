import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsInt, IsNotEmpty, IsOptional, IsString, ValidateNested } from 'class-validator';
import { UpdateAgentToolGroupDto } from './update-agent-tool-group.dto';

export class CreateAgentToolCategoryDto {
    @IsNotEmpty()
    @IsString()
    @ApiProperty()
    name: string;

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
    @Type(() => UpdateAgentToolGroupDto)
    @ApiProperty({ required: false })
    toolGroups: UpdateAgentToolGroupDto[];

    @IsOptional()
    @IsArray()
    @Type(() => Number)
    @IsInt({ each: true })
    @ApiProperty({ required: false })
    toolGroupsIds: number[];

    @IsOptional()
    @IsString()
    @ApiProperty({ required: false })
    toolGroupsCommand: string;
}
