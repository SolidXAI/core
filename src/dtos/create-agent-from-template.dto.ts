import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsNotEmpty, IsOptional, IsString, MaxLength, Min } from 'class-validator';

/** The short create dialog: a name, an optional description and a starting template. */
export class CreateAgentFromTemplateDto {
    @IsString()
    @IsNotEmpty()
    @ApiProperty()
    templateKey: string;

    @IsString()
    @IsNotEmpty()
    @MaxLength(200)
    @ApiProperty()
    title: string;

    @IsOptional()
    @IsString()
    @ApiProperty({ required: false })
    description?: string;

    /** Needed only when the agentHubDefaultModule setting is empty. */
    @IsOptional()
    @IsInt()
    @Min(1)
    @ApiProperty({ required: false })
    moduleId?: number;
}
