import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateAgentSessionDto } from '../dtos/create-agent-session.dto';
import { UpdateAgentSessionDto } from '../dtos/update-agent-session.dto';
import { AgentSessionService } from './agent-session.service';

describe('live runtime and historical session provenance', () => {
    it('defaults new sessions to AgentHub and rejects retired runtime writes', async () => {
        expect(plainToInstance(CreateAgentSessionDto, {}).runtime).toBe('agentHub');
        const errors = await validate(plainToInstance(CreateAgentSessionDto, { runtime: 'solidx' }), { skipMissingProperties: true });
        expect(errors.some(error => error.property === 'runtime')).toBe(true);
        const nullErrors = await validate(plainToInstance(CreateAgentSessionDto, { runtime: null }));
        expect(nullErrors.some(error => error.property === 'runtime')).toBe(true);
    });

    it('does not relabel existing rows when an unrelated field is updated', async () => {
        expect(plainToInstance(UpdateAgentSessionDto, { status: 'completed' }).runtime).toBeUndefined();
        const historical = plainToInstance(UpdateAgentSessionDto, { runtime: 'solidx', status: 'completed' });
        const errors = await validate(historical, { skipMissingProperties: true });
        expect(errors.some(error => error.property === 'runtime')).toBe(false);
        expect(historical.runtime).toBe('solidx');
    });

    it('never sends retired or unknown sessions to AgentHub cancellation', () => {
        const service = Object.create(AgentSessionService.prototype) as any;
        const row = { sessionId: 'saved-session', status: 'running', deletedAt: null };
        expect(service.canCancelSession({ ...row, runtime: 'agentHub' })).toBe(true);
        for (const runtime of ['solidx', null]) {
            const historical = { ...row, runtime };
            expect(service.canCancelSession(historical)).toBe(false);
            expect(historical.runtime).toBe(runtime);
        }
    });
});
