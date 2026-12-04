import { CommonEntity } from 'src/entities/common.entity';
import { Entity, JoinColumn, ManyToOne, Column, Index, RelationId } from 'typeorm';
import { AgentRegistry } from './agent-registry.entity';
import { AgentToolRegistry } from './agent-tool-registry.entity'
import { getColumnType } from 'src/helpers/typeorm-db-helper';

@Entity('ss_agent_tool')
export class AgentTool extends CommonEntity {
    @Index('ix_ss_agent_tool_agent_registry_id')
    @ManyToOne(() => AgentRegistry, { onDelete: "CASCADE", nullable: false })
    @JoinColumn()
    agentRegistry: AgentRegistry;

    @RelationId((agentTool: AgentTool) => agentTool.agentRegistry)
    agentRegistryId: number;

    @Index('ix_ss_agent_tool_registry_id')
    @ManyToOne(() => AgentToolRegistry, { onDelete: "CASCADE", nullable: false })
    @JoinColumn()
    agentToolRegistry: AgentToolRegistry;

    @Column({ ...getColumnType('boolean'), default: false })
    requiresApproval: boolean = false;

    @Index({ unique: true })
    @Column({ type: "varchar", nullable: true })
    agentToolKey: string;
}
