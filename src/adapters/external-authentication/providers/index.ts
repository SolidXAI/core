import { IExternalAuthenticationAdapter } from '../interfaces';
import { GoogleAuthenticationAdapter } from './google/adapter';
import { MicrosoftAuthenticationAdapter } from './microsoft/adapter';
import { LinkedinAuthenticationAdapter } from './linkedin/adapter';
import { FacebookAuthenticationAdapter } from './facebook/adapter';
import { XAuthenticationAdapter } from './x/adapter';
import { GithubAuthenticationAdapter } from './github/adapter';
import { SlackAuthenticationAdapter } from './slack/adapter';
import { AtlassianAuthenticationAdapter } from './atlassian/adapter';

export const builtInAdapters: Readonly<Record<string, IExternalAuthenticationAdapter>> = Object.freeze({
    google: new GoogleAuthenticationAdapter(),
    microsoft: new MicrosoftAuthenticationAdapter(),
    linkedin: new LinkedinAuthenticationAdapter(),
    facebook: new FacebookAuthenticationAdapter(),
    x: new XAuthenticationAdapter(),
    github: new GithubAuthenticationAdapter(),
    slack: new SlackAuthenticationAdapter(),
    atlassian: new AtlassianAuthenticationAdapter(),
});
