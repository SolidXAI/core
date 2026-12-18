import { IsInt,IsOptional, IsString, IsNotEmpty, IsJSON, IsNumber, IsDate, ValidateNested, IsArray, IsIn } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { UpdateAgentJobDto } from './update-agent-job.dto';
import { UpdateAgentEventDto } from './update-agent-event.dto';
import { UpdateAgentSessionCheckpointDto } from './update-agent-session-checkpoint.dto';
import { UpdateAgentHumanRequestDto } from './update-agent-human-request.dto';
import { UpdateAgentBrowserSessionDto } from './update-agent-browser-session.dto';
import { UpdateAgentContextArchiveDto } from './update-agent-context-archive.dto';

export class UpdateAgentSessionDto {
    @IsOptional()
    @IsInt()
    id: number;

    @IsOptional()
    @IsInt()
    @ApiProperty()
    agentId: number;

    @IsString()
    @IsOptional()
    @ApiProperty()
    agentUserKey: string;

    @IsOptional()
    @IsInt()
    @ApiProperty()
    processId: number;

    @IsString()
    @IsOptional()
    @ApiProperty()
    processUserKey: string;

    @IsNotEmpty()
    @IsOptional()
    @IsString()
    @ApiProperty({ description: "Original session entry point. Use api or webhook for the background jobs inbox." })
    trigger: string;

    @IsOptional()
    @IsString()
    // Existing provenance may be round-tripped when editing historical records.
    @IsIn(["solidx", "agentHub"])
    @ApiProperty({ enum: ["solidx", "agentHub"], required: false })
    runtime?: "solidx" | "agentHub";

    @IsOptional()
    @IsInt()
    @ApiProperty()
    userId: number;

    @IsString()
    @IsOptional()
    @ApiProperty()
    userUserKey: string;

    @IsNotEmpty()
    @IsOptional()
    @IsString()
    @ApiProperty({ description: "queued: Background session waiting for its first job to be claimed; active: Interactive session open, waiting for the user's next message; running: A turn is executing; awaiting_input: Parked on a request_human_input question; awaiting_approval: Parked on a tool approval; completed, failed, cancelled, expired: Terminal." })
    status: string;

    @IsNotEmpty()
    @IsOptional()
    @IsString()
    @ApiProperty()
    inputs: string;

    @IsNotEmpty()
    @IsOptional()
    @IsInt()
    @ApiProperty()
    configVersion: number;

    @IsNotEmpty()
    @IsOptional()
    @IsInt()
    @ApiProperty()
    turnCount: number;

    @IsNotEmpty()
    @IsOptional()
    @IsInt()
    @ApiProperty()
    totalSteps: number;

    @IsNotEmpty()
    @IsOptional()
    @IsInt()
    @ApiProperty()
    totalInputTokens: number;

    @IsNotEmpty()
    @IsOptional()
    @IsInt()
    @ApiProperty()
    totalOutputTokens: number;

    @IsNotEmpty()
    @IsOptional()
    @IsNumber()
    @ApiProperty()
    totalCost: number;

    @IsOptional()
    @IsString()
    @ApiProperty()
    error: string;

    @IsOptional()
    @IsDate()
    @ApiProperty()
    endedAt: Date;

    @IsOptional()
    @IsString()
    @ApiProperty()
    reasoningModelKey: string;

    @IsOptional()
    @IsString()
    @ApiProperty()
    fastModelKey: string;

    @IsOptional()
    @IsString()
    @ApiProperty({ required: false, nullable: true, description: "Optional reference ID supplied by the host application." })
    hostRefId?: string | null;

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
    @ApiProperty()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => UpdateAgentEventDto)
    agentEvents: UpdateAgentEventDto[];

    @IsOptional()
    @IsArray()
    @ApiProperty()
    agentEventsIds: number[];

    @IsString()
    @IsOptional()
    @ApiProperty()
    agentEventsCommand: string;

    @IsOptional()
    @ApiProperty()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => UpdateAgentSessionCheckpointDto)
    agentSessionCheckpoints: UpdateAgentSessionCheckpointDto[];

    @IsOptional()
    @IsArray()
    @ApiProperty()
    agentSessionCheckpointsIds: number[];

    @IsString()
    @IsOptional()
    @ApiProperty()
    agentSessionCheckpointsCommand: string;

    @IsOptional()
    @ApiProperty()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => UpdateAgentHumanRequestDto)
    agentHumanRequests: UpdateAgentHumanRequestDto[];

    @IsOptional()
    @IsArray()
    @ApiProperty()
    agentHumanRequestsIds: number[];

    @IsString()
    @IsOptional()
    @ApiProperty()
    agentHumanRequestsCommand: string;

    @IsOptional()
    @ApiProperty()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => UpdateAgentBrowserSessionDto)
    agentBrowserSessions: UpdateAgentBrowserSessionDto[];

    @IsOptional()
    @IsArray()
    @ApiProperty()
    agentBrowserSessionsIds: number[];

    @IsString()
    @IsOptional()
    @ApiProperty()
    agentBrowserSessionsCommand: string;

    @IsOptional()
    @ApiProperty()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => UpdateAgentContextArchiveDto)
    agentContextArchives: UpdateAgentContextArchiveDto[];

    @IsOptional()
    @IsArray()
    @ApiProperty()
    agentContextArchivesIds: number[];

    @IsString()
    @IsOptional()
    @ApiProperty()
    agentContextArchivesCommand: string;
}
