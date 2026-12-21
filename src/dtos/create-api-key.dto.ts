import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsDateString, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class CreateApiKeyDto {
    @ApiProperty({ example: 'Production Server' })
    @IsString()
    @IsNotEmpty()
    name: string;

    @ApiPropertyOptional({ description: 'Use this key for automatic agent sign-in.' })
    @IsBoolean()
    @IsOptional()
    isDefault?: boolean;

    @ApiPropertyOptional({ example: '2027-01-01T00:00:00.000Z' })
    @IsDateString()
    @IsOptional()
    expiresAt?: string;
}
