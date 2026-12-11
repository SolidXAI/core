import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class TestAiProviderDto {
    @IsString()
    @IsNotEmpty()
    @MaxLength(200)
    @ApiProperty()
    providerId: string;

    @IsString()
    @IsNotEmpty()
    @MaxLength(300)
    @ApiProperty()
    model: string;
}
