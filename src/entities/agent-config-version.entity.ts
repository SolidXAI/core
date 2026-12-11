import { CommonEntity } from 'src/entities/common.entity';
import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { AgentRegistry } from './agent-registry.entity';
import { getColumnType } from 'src/helpers/typeorm-db-helper';

@Entity('ss_agent_config_version')
@Index(['agentRegistry', 'versionNumber'], { unique: true })
export class AgentConfigVersion extends CommonEntity {
    @Column({ type: 'integer' })
    versionNumber: number;

    @Column({ type: 'varchar', nullable: true })
    name: string | null;

    @Column({ type: 'text', nullable: true })
    description: string | null;

    // Everything the agent runs on at this version (see helpers/agent-config-snapshot.ts).
    // NULL marks a version published before snapshots existed.
    @Column({ type: 'simple-json', nullable: true, ...getColumnType('simpleJsonLargeText') })
    config: Record<string, any> | null;

    @Column({ type: 'varchar', nullable: true })
    configChecksum: string | null;

    @ManyToOne(() => AgentRegistry, agent => agent.configVersions, { onDelete: 'CASCADE', nullable: false })
    @JoinColumn({ name: 'agent_registry_id', referencedColumnName: 'id' })
    agentRegistry: AgentRegistry;
}
