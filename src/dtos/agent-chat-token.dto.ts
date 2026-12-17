import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsInt, IsNotEmpty, IsOptional, IsString, MaxLength, Min } from 'class-validator';

export class AgentChatTokenDto {
    @ApiPropertyOptional()
    @IsOptional()
    @IsInt()
    @Min(1)
    agentId?: number;

    @ApiPropertyOptional()
    @IsOptional()
    @IsString()
    @IsNotEmpty()
    @MaxLength(512)
    agentName?: string;

    @ApiPropertyOptional({ enum: ['agentHub', 'solidx'], default: 'agentHub' })
    @IsOptional()
    @IsIn(['agentHub', 'solidx'])
    runtime?: 'agentHub' | 'solidx';
}
