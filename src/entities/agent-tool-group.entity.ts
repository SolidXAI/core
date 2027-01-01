import { CommonEntity } from 'src/entities/common.entity';
import { Entity, Column, Index, JoinColumn, JoinTable, ManyToMany, ManyToOne, OneToMany } from 'typeorm';
import { getColumnType } from 'src/helpers/typeorm-db-helper';
import { ModuleMetadata } from './module-metadata.entity';
import { AgentToolCategory } from './agent-tool-category.entity';
import { AgentToolRegistry } from './agent-tool-registry.entity';

@Entity('ss_agent_tool_group')
export class AgentToolGroup extends CommonEntity {
    @Index({ unique: true })
    @Column({ type: 'varchar' })
    name: string;

    @Column({ type: 'varchar' })
    title: string;

    @Column({ nullable: true, ...getColumnType('longText') })
    description?: string;

    @Column({ type: 'varchar', nullable: true })
    iconName?: string;

    /** Settings the tools in this group need. Describes the settings only, never their values. */
    @Column({ type: 'simple-json', nullable: true, ...getColumnType('simpleJsonLargeText') })
    configurationSchema?: any;

    /** Saved settings of this group, by setting name. */
    @Column({ type: 'simple-json', nullable: true, ...getColumnType('simpleJsonLargeText') })
    configurationValues?: any;

    /**
     * Whether the saved settings are complete, so the group's tools may be published. Set by AgentToolGroupService only;
     * null means a row from before this column that has not been checked yet.
     */
    @Column({ ...getColumnType('boolean'), nullable: true })
    configured?: boolean | null;

    /** Agent chat session in which Ozzy works on this group; lets the UI reopen that chat. */
    @Column({ type: 'varchar', nullable: true })
    proposalSessionId?: string | null;

    @Index()
    @ManyToOne(() => ModuleMetadata, { onDelete: 'RESTRICT', nullable: false })
    @JoinColumn({ name: 'module_id', referencedColumnName: 'id' })
    module: ModuleMetadata;

    @ManyToMany(() => AgentToolCategory, category => category.toolGroups)
    @JoinTable()
    categories: AgentToolCategory[];

    @OneToMany(() => AgentToolRegistry, tool => tool.toolGroup)
    tools: AgentToolRegistry[];
}
