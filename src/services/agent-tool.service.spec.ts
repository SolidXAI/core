import { AgentSecretService } from './agent-secret.service';
import { AgentToolService } from './agent-tool.service';
import { AgentConfigLinkService } from './agent-config-version.service';
import { AgentSecret } from '../entities/agent-secret.entity';
import { AgentTool } from '../entities/agent-tool.entity';
import { Secret } from '../entities/secret.entity';

const group = {
    configurationSchema: [{ name: 'baseUrl', type: 'shortText' }, { name: 'token', type: 'secret' }, { name: 'other', type: 'secret' }],
    configurationValues: { baseUrl: '$NOT_A_SECRET', token: '$JIRA-TOKEN', other: '$OTHER' },
};

function setup({ toolGroup = group as any, linked = [] as any[], secrets = [{ id: 1, key: 'JIRA-TOKEN' }, { id: 2, key: 'OTHER' }] } = {}) {
    const links = [...linked];
    const findSecrets = jest.fn(async (_options: any) => secrets);
    const createSecretLink = jest.fn(async (dto: any) => { links.push({ envVarName: dto.envVarName, secret: { id: dto.secretId } }); });
    const repositories = new Map<any, any>([
        [AgentTool, { findOne: async () => ({ agentRegistry: { id: 7 }, agentToolRegistry: { toolGroup } }) }],
        [Secret, { find: findSecrets }],
        [AgentSecret, { find: async () => [...links] }],
    ]);
    const warn = jest.fn();
    const entityManager = { getRepository: (entity: any) => repositories.get(entity) };
    const agentSecretService: AgentSecretService = Object.create(AgentSecretService.prototype);
    Object.assign(agentSecretService, { entityManager, logger: { warn }, create: createSecretLink });
    const service: AgentToolService = Object.create(AgentToolService.prototype);
    Object.assign(service, { entityManager, agentSecretService });
    return { service, createSecretLink, findSecrets, warn };
}

describe('AgentToolService links the secrets of a tool group', () => {
    beforeEach(() => {
        jest.spyOn(AgentConfigLinkService.prototype, 'create').mockResolvedValue({ id: 5 } as any);
        jest.spyOn(AgentConfigLinkService.prototype, 'createMany').mockResolvedValue([{ id: 5 }, { id: 6 }] as any);
    });
    afterEach(() => jest.restoreAllMocks());

    it('along with the tool, and names them in the response', async () => {
        const { service, createSecretLink, findSecrets } = setup();
        expect(await service.create({})).toEqual({ id: 5, linkedSecrets: ['JIRA-TOKEN', 'OTHER'] });
        expect(createSecretLink.mock.calls.map(([dto]) => dto)).toEqual([
            { agentRegistryId: 7, secretId: 1, envVarName: 'JIRA_TOKEN' }, { agentRegistryId: 7, secretId: 2, envVarName: 'OTHER' },
        ]);
        expect(findSecrets.mock.calls[0][0].where.key.value).toEqual(['JIRA-TOKEN', 'OTHER']);
        expect(findSecrets.mock.calls[0][0].where.status).toBe('active');
        expect(findSecrets.mock.calls[0][0].select).toEqual({ id: true, key: true });
    });

    it('but not the ones the agent has, and picks a name that is free', async () => {
        const { service, createSecretLink } = setup({ linked: [{ envVarName: 'MINE', secret: { id: 2 } }, { envVarName: 'JIRA_TOKEN', secret: { id: 9 } }] });
        expect((await service.create({})).linkedSecrets).toEqual(['JIRA-TOKEN']);
        expect(createSecretLink.mock.calls.map(([dto]) => dto.envVarName)).toEqual(['JIRA_TOKEN_2']);
    });

    it('once for several tools of the same group', async () => {
        const { service, createSecretLink } = setup();
        expect((await service.createMany([{}, {}])).map((link) => link.linkedSecrets)).toEqual([['JIRA-TOKEN', 'OTHER'], []]);
        expect(createSecretLink).toHaveBeenCalledTimes(2);
    });

    it('and does nothing for a tool without a group', async () => {
        const { service, createSecretLink, findSecrets } = setup({ toolGroup: null });
        expect((await service.create({})).linkedSecrets).toEqual([]);
        expect(findSecrets).not.toHaveBeenCalled();
        expect(createSecretLink).not.toHaveBeenCalled();
    });

    it('and keeps the tool when a secret cannot be linked', async () => {
        const { service, createSecretLink, warn } = setup();
        createSecretLink.mockRejectedValueOnce(new Error('no'));
        expect(await service.create({})).toEqual({ id: 5, linkedSecrets: [] });
        expect(warn).toHaveBeenCalledTimes(1);
    });
});
