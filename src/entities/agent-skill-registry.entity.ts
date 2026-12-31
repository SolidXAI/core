import { CommonEntity } from 'src/entities/common.entity';
import { Entity, Column, Index, JoinColumn, JoinTable, ManyToMany, ManyToOne, OneToMany } from 'typeorm';
import { ModuleMetadata } from 'src/entities/module-metadata.entity';
import { AgentHubTag } from './agent-hub-tag.entity';
import { AgentSkill } from './agent-skill.entity'
import { getColumnType } from 'src/helpers/typeorm-db-helper';

@Entity('ss_agent_skill_registry')
export class AgentSkillRegistry extends CommonEntity {
    @Index({ unique: true })
    @Column({ type: "varchar" })
    name: string;

    /** Name people see. When empty, the UI makes one from `name`: "search_issues" is shown as "Search Issues". */
    @Column({ type: "varchar", nullable: true })
    displayName?: string | null;

    @Column({ type: "varchar", default: "custom" })
    type: string = "custom";

    @Column({ type: "varchar", nullable: true })
    iconName?: string;

    @Column({ ...getColumnType('longText') })
    description: string;

    @Column({ ...getColumnType('longText') })
    body: string;

    /** Agent chat session in which Ozzy drafted this skill; lets the UI reopen that chat. */
    @Column({ type: "varchar", nullable: true })
    proposalSessionId: string | null;

    @Index()
    @ManyToOne(() => ModuleMetadata, { onDelete: "RESTRICT", nullable: false })
    @JoinColumn({ name: 'module_id', referencedColumnName: 'id' })
    module: ModuleMetadata;

    @ManyToMany(() => AgentHubTag, tag => tag.skills, { cascade: ['insert', 'update'] })
    @JoinTable()
    tags: AgentHubTag[];

    @OneToMany(() => AgentSkill, agentSkill => agentSkill.agentSkillRegistry, { cascade: true })
    agentSkills: AgentSkill[];
}
