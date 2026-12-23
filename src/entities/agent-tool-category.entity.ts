import { CommonEntity } from 'src/entities/common.entity';
import { Entity, Column, Index, JoinColumn, ManyToMany, ManyToOne } from 'typeorm';
import { ModuleMetadata } from './module-metadata.entity';
import { AgentToolGroup } from './agent-tool-group.entity';

@Entity('ss_agent_tool_category')
export class AgentToolCategory extends CommonEntity {
    @Index({ unique: true })
    @Column({ type: 'varchar' })
    name: string;

    @Index()
    @ManyToOne(() => ModuleMetadata, { onDelete: 'RESTRICT', nullable: false })
    @JoinColumn({ name: 'module_id', referencedColumnName: 'id' })
    module: ModuleMetadata;

    @ManyToMany(() => AgentToolGroup, toolGroup => toolGroup.categories)
    toolGroups: AgentToolGroup[];
}
