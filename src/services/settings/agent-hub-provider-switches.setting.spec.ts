import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { SettingLevel } from '../../interfaces';
import { SettingService } from '../setting.service';
import { SolidCoreDefaultSettingsProvider } from './default-settings-provider.service';

// AgentHub keeps the Providers page's on/off switches in this setting, so every worker follows them, and writes the
// row itself.
describe('agentHubProviderSwitches setting', () => {
  const definition = () =>
    new SolidCoreDefaultSettingsProvider().getSettings().find((s: any) => s.key === 'agentHubProviderSwitches') as any;

  it('is kept out of the settings screen and API', () => {
    expect(definition()).toMatchObject({ level: SettingLevel.SystemEnv, value: null });
    expect(definition().encrypted).toBeFalsy();
  });

  it('cannot be changed through the settings bulk update', async () => {
    const service = new SettingService(
      null as any, null as any, { getSettingsProviders: () => [] } as any, null as any, null as any,
      { getActiveUser: () => ({ sub: 1 }) } as any, null as any,
    );
    (service as any).settingsByKey = new Map([['agentHubProviderSwitches', definition()]]);
    await expect(service.updateSettings([{ key: 'agentHubProviderSwitches', value: '{}' } as any]))
      .rejects.toBeInstanceOf(BadRequestException);
  });
});
