import { IsInt,IsOptional, IsString, IsNotEmpty, IsJSON, IsNumber, ValidateNested, IsArray, Min, ValidateIf } from 'class-validator';
import { IsIn, Max } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { UpdateAgentToolDto } from './update-agent-tool.dto';
import { UpdateAgentSkillDto } from './update-agent-skill.dto';
import { UpdateAgentRoleDto } from './update-agent-role.dto';
import { UpdateAgentSecretDto } from './update-agent-secret.dto';
import { UpdateAgentProcessDto } from './update-agent-process.dto';
import { UpdateAgentSessionDto } from './update-agent-session.dto';
import { UpdateAgentJobDto } from './update-agent-job.dto';
import { UpdateAgentHubTagDto } from './update-agent-hub-tag.dto';

export class UpdateAgentRegistryDto {
    @IsOptional()
    @IsInt()
    id: number;

    @IsNotEmpty()
    @IsOptional()
    @IsString()
    @ApiProperty()
    name: string;

    @IsNotEmpty()
    @IsOptional()
    @IsString()
    @ApiProperty()
    title: string;

    @IsOptional()
    @IsString()
    @ApiProperty({ required: false })
    description?: string;

    @IsOptional()
    @IsString()
    @ApiProperty({ required: false })
    iconName?: string;

    @IsNotEmpty()
    @IsOptional()
    @IsString()
    @ApiProperty()
    systemPrompt: string;

    @IsNotEmpty()
    @IsOptional()
    @IsString()
    @ApiProperty()
    requiredInputs: string;

    @IsNotEmpty()
    @IsOptional()
    @IsString()
    @ApiProperty()
    reasoningModelKey: string;

    // May be empty: an agent that runs on a CLI provider has no fast model (its reasoningModelKey names the CLI).
    @IsOptional()
    @IsString()
    @ApiProperty({ required: false })
    fastModelKey: string;

    @IsNotEmpty()
    @IsOptional()
    @IsString()
    @ApiProperty()
    status: string;

    @IsNotEmpty()
    @IsOptional()
    @IsInt()
    @ApiProperty()
    stepLimit: number;

    @IsNotEmpty()
    @IsOptional()
    @IsInt()
    @ApiProperty()
    turnStepLimit: number;

    @IsNotEmpty()
    @IsOptional()
    @IsNumber()
    @ApiProperty()
    costLimit: number;

    @IsOptional()
    @IsInt()
    @ApiProperty({ required: false })
    configVersion?: number;

    @IsOptional()
    @IsString()
    @IsNotEmpty()
    @ApiProperty({ required: false, nullable: true, type: String })
    runner?: string | null;

    @ValidateIf((_object, value) => value !== undefined)
    @IsInt()
    @Min(0)
    @ApiProperty({ required: false, minimum: 0 })
    minProcesses?: number;

    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    @ApiProperty({ required: false, nullable: true, type: Number, minimum: 1 })
    maxProcesses?: number | null;

    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    @ApiProperty({ required: false, nullable: true, type: Number, minimum: 1 })
    processCpu?: number | null;

    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    @ApiProperty({ required: false, nullable: true, type: Number, minimum: 1 })
    processMemory?: number | null;

    @IsOptional()
    @IsInt()
    @ApiProperty({ required: false })
    moduleId: number;

    @IsString()
    @IsOptional()
    @ApiProperty({ required: false })
    moduleUserKey: string;

    @IsOptional()
    @ApiProperty({ required: false })
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => UpdateAgentHubTagDto)
    tags: UpdateAgentHubTagDto[];

    @IsOptional()
    @IsArray()
    @Type(() => Number)
    @IsInt({ each: true })
    @ApiProperty({ required: false })
    tagsIds: number[];

    @IsString()
    @IsOptional()
    @ApiProperty({ required: false })
    tagsCommand: string;

    @IsOptional()
    @ApiProperty()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => UpdateAgentToolDto)
    agentTools: UpdateAgentToolDto[];

    @IsOptional()
    @IsArray()
    @ApiProperty()
    agentToolsIds: number[];

    @IsString()
    @IsOptional()
    @ApiProperty()
    agentToolsCommand: string;

    @IsOptional()
    @ApiProperty()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => UpdateAgentSkillDto)
    agentSkills: UpdateAgentSkillDto[];

    @IsOptional()
    @IsArray()
    @ApiProperty()
    agentSkillsIds: number[];

    @IsString()
    @IsOptional()
    @ApiProperty()
    agentSkillsCommand: string;

    @IsOptional()
    @ApiProperty()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => UpdateAgentRoleDto)
    agentRoles: UpdateAgentRoleDto[];

    @IsOptional()
    @IsArray()
    @ApiProperty()
    agentRolesIds: number[];

    @IsString()
    @IsOptional()
    @ApiProperty()
    agentRolesCommand: string;

    @IsOptional()
    @ApiProperty()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => UpdateAgentSecretDto)
    agentSecrets: UpdateAgentSecretDto[];

    @IsOptional()
    @IsArray()
    @ApiProperty()
    agentSecretsIds: number[];

    @IsString()
    @IsOptional()
    @ApiProperty()
    agentSecretsCommand: string;

    @IsOptional()
    @ApiProperty()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => UpdateAgentProcessDto)
    agentProcesses: UpdateAgentProcessDto[];

    @IsOptional()
    @IsArray()
    @ApiProperty()
    agentProcessesIds: number[];

    @IsString()
    @IsOptional()
    @ApiProperty()
    agentProcessesCommand: string;

    @IsOptional()
    @ApiProperty()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => UpdateAgentSessionDto)
    agentSessions: UpdateAgentSessionDto[];

    @IsOptional()
    @IsArray()
    @ApiProperty()
    agentSessionsIds: number[];

    @IsString()
    @IsOptional()
    @ApiProperty()
    agentSessionsCommand: string;

    @IsOptional()
    @ApiProperty()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => UpdateAgentJobDto)
    agentJobs: UpdateAgentJobDto[];

    @IsOptional()
    @IsArray()
    @ApiProperty()
    agentJobsIds: number[];

    @IsString()
    @IsOptional()
    @ApiProperty()
    agentJobsCommand: string;


    @IsOptional()
    @IsNumber()
    @Min(0)
    @Max(2)
    @ApiProperty({ required: false, nullable: true, description: "Leave unset to use the provider default." })
    temperatureReasoningModel?: number | null;

    @IsOptional()
    @IsNumber()
    @Min(0)
    @Max(1)
    @ApiProperty({ required: false, nullable: true, description: "Leave unset to use the provider default." })
    topPReasoningModel?: number | null;

    @IsOptional()
    @IsIn(["none", "minimal", "low", "medium", "high", "xhigh", "max"])
    @ApiProperty({ required: false, nullable: true, description: "Leave unset to use the provider default." })
    reasoningEffortReasoningModel?: string | null;

    @IsOptional()
    @IsNumber()
    @Min(0)
    @Max(2)
    @ApiProperty({ required: false, nullable: true, description: "Leave unset to use the provider default." })
    temperatureFastModel?: number | null;

    @IsOptional()
    @IsNumber()
    @Min(0)
    @Max(1)
    @ApiProperty({ required: false, nullable: true, description: "Leave unset to use the provider default." })
    topPFastModel?: number | null;

    @IsOptional()
    @IsIn(["none", "minimal", "low", "medium", "high", "xhigh", "max"])
    @ApiProperty({ required: false, nullable: true, description: "Leave unset to use the provider default." })
    reasoningEffortFastModel?: string | null;

    @IsOptional()
    @IsString()
    @ApiProperty({ required: false, nullable: true, description: "Destination for signed AgentHub session completion events." })
    webhookUrl?: string | null;

    @IsOptional()
    @IsString()
    @ApiProperty({ required: false, nullable: true, description: "Agent chat session in which SolidX Native proposed this agent." })
    proposalSessionId?: string | null;
}
