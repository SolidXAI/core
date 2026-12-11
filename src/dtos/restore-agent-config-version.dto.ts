import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString } from 'class-validator';

export class RestoreAgentConfigVersionDto {
    @IsOptional()
    @IsString()
    @ApiProperty({ required: false })
    name?: string;

    @IsOptional()
    @IsString()
    @ApiProperty({ required: false })
    description?: string;

    /** Also set the draft back to the restored version (default true). */
    @IsOptional()
    @IsBoolean()
    @ApiProperty({ required: false, default: true })
    resetDraft?: boolean;
}
