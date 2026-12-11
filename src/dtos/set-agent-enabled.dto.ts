import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';

/** The agent's On/Off switch: it changes only the status, never the draft or the published version. */
export class SetAgentEnabledDto {
    @IsBoolean()
    @ApiProperty()
    enabled: boolean;
}
