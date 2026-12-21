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

    /** Compatibility discriminator; AgentHub is the sole live backend. */
    @ApiPropertyOptional({ enum: ['agentHub'], default: 'agentHub' })
    @IsOptional()
    @IsIn(['agentHub'])
    runtime?: 'agentHub';
}
