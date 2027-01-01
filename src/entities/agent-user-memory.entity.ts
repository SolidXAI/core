import { CommonEntity } from 'src/entities/common.entity';
import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { User } from './user.entity';
import { AgentRegistry } from './agent-registry.entity';
import { AgentSession } from './agent-session.entity';
import { getColumnType } from 'src/helpers/typeorm-db-helper';

@Entity('ss_agent_user_memory')
@Index('ix_ss_agent_user_memory_owner_recent', ['user', 'agent', 'deletedAt', 'updatedAt', 'id'])
export class AgentUserMemory extends CommonEntity {
    @ManyToOne(() => User, { onDelete: 'CASCADE', nullable: false })
    @JoinColumn()
    user: User;

    @Index('ix_ss_agent_user_memory_agent_id')
    @ManyToOne(() => AgentRegistry, { onDelete: 'CASCADE', nullable: false })
    @JoinColumn()
    agent: AgentRegistry;

    @Column({ ...getColumnType('longText') })
    memory: string;

    @Column({ type: 'varchar' })
    type: 'explicit' | 'implicit';

    @Index('ix_ss_agent_user_memory_session_id')
    @ManyToOne(() => AgentSession, { onDelete: 'SET NULL', nullable: true })
    @JoinColumn()
    session: AgentSession | null;
}
