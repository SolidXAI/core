import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { SettingLevel } from '../../interfaces';
import { SettingService } from '../setting.service';
import { SolidCoreDefaultSettingsProvider } from './default-settings-provider.service';

// AgentHub keeps the CLI providers' API keys in this setting, encrypted, and writes the row itself.
describe('agentHubProviderCredentials setting', () => {
  const definition = () =>
    new SolidCoreDefaultSettingsProvider().getSettings().find((s: any) => s.key === 'agentHubProviderCredentials') as any;

  it('is encrypted and kept out of the settings screen and API', () => {
    expect(definition()).toMatchObject({ level: SettingLevel.SystemEnv, encrypted: true, value: null });
  });

  it('cannot be changed through the settings bulk update', async () => {
    const service = new SettingService(
      null as any, null as any, { getSettingsProviders: () => [] } as any, null as any, null as any,
      { getActiveUser: () => ({ sub: 1 }) } as any, null as any,
    );
    (service as any).settingsByKey = new Map([['agentHubProviderCredentials', definition()]]);
    await expect(service.updateSettings([{ key: 'agentHubProviderCredentials', value: '{}' } as any]))
      .rejects.toBeInstanceOf(BadRequestException);
  });
});
