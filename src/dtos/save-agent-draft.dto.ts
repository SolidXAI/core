import { ApiProperty } from '@nestjs/swagger';
import { IsObject, IsOptional } from 'class-validator';
import { UpdateAgentLinksDto } from './update-agent-links.dto';

/**
 * The whole agent draft saved at once (AgentRegistryService.saveDraft): the agent's own fields, in the
 * same shape as PUT /agent-registry/:id, and every link, in the shape of PUT /agent-registry/:id/links.
 * The agent fields go through the same generic CRUD validation as the ordinary save.
 */
export class SaveAgentDraftDto {
    @IsObject()
    @ApiProperty({ description: 'Agent fields, as for the ordinary create or update' })
    agent: Record<string, any>;

    @IsOptional()
    @IsObject()
    @ApiProperty({ required: false, type: UpdateAgentLinksDto })
    links?: UpdateAgentLinksDto;
}
