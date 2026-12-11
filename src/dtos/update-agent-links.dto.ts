import { ApiProperty } from '@nestjs/swagger';
import { IsArray, IsOptional } from 'class-validator';

/** Every link of an agent, replaced together (AgentRegistryService.replaceLinks). */
export class UpdateAgentLinksDto {
    @IsOptional()
    @IsArray()
    @ApiProperty({ required: false, description: '[{ id: skill registry id, alwaysInclude }]' })
    skills?: Array<{ id: number; alwaysInclude?: boolean }>;

    @IsOptional()
    @IsArray()
    @ApiProperty({ required: false, description: '[{ id: tool registry id, requiresApproval }]' })
    tools?: Array<{ id: number; requiresApproval?: boolean }>;

    @IsOptional()
    @IsArray()
    @ApiProperty({ required: false, description: 'Role ids' })
    roles?: number[];

    @IsOptional()
    @IsArray()
    @ApiProperty({ required: false, description: '[{ id: secret id, envVarName }]' })
    secrets?: Array<{ id: number; envVarName: string }>;
}
