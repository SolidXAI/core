import { CommonEntity } from 'src/entities/common.entity';
import { Entity, Column, Index, JoinColumn, JoinTable, ManyToMany, ManyToOne, OneToMany } from 'typeorm';
import { ModuleMetadata } from 'src/entities/module-metadata.entity';
import { AgentHubTag } from './agent-hub-tag.entity';
import { AgentTool } from './agent-tool.entity'
import { AgentToolGroup } from './agent-tool-group.entity';
import { getColumnType } from 'src/helpers/typeorm-db-helper';

@Entity('ss_agent_tool_registry')
export class AgentToolRegistry extends CommonEntity {
    @Index({ unique: true })
    @Column({ type: "varchar" })
    name: string;

    /** Name people see. When empty, the UI makes one from `name`: "search_issues" is shown as "Search Issues". */
    @Column({ type: "varchar", nullable: true })
    displayName?: string | null;

    @Column({ type: "varchar" })
    type: string;

    @Column({ type: "varchar", nullable: true })
    iconName?: string;

    @Column({ ...getColumnType('longText') })
    description: string;

    @Column({ ...getColumnType('longText') })
    sourceCode: string = "";

    @Column({ type: "varchar", nullable: true })
    checksum?: string;

    @Column({ type: "varchar", default: "inactive" })
    status: string = "inactive";

    @Column({ nullable: true, ...getColumnType('longText') })
    lastLoadError: string;

    /** Agent chat session in which Ozzy drafted this tool; lets the UI reopen that chat. */
    @Column({ type: "varchar", nullable: true })
    proposalSessionId: string | null;

    @Index()
    @ManyToOne(() => ModuleMetadata, { onDelete: "RESTRICT", nullable: false })
    @JoinColumn({ name: 'module_id', referencedColumnName: 'id' })
    module: ModuleMetadata;

    @Index()
    @ManyToOne(() => AgentToolGroup, toolGroup => toolGroup.tools, { onDelete: "SET NULL", nullable: true })
    @JoinColumn({ name: 'tool_group_id', referencedColumnName: 'id' })
    toolGroup: AgentToolGroup;

    @ManyToMany(() => AgentHubTag, tag => tag.tools, { cascade: ['insert', 'update'] })
    @JoinTable()
    tags: AgentHubTag[];

    @OneToMany(() => AgentTool, agentTool => agentTool.agentToolRegistry, { cascade: true })
    agentTools: AgentTool[];
}
