import { IExternalAuthenticationAdapter } from '../interfaces';
import { GoogleAuthenticationAdapter } from './google/adapter';
import { MicrosoftAuthenticationAdapter } from './microsoft/adapter';
import { LinkedinAuthenticationAdapter } from './linkedin/adapter';
import { FacebookAuthenticationAdapter } from './facebook/adapter';
import { XAuthenticationAdapter } from './x/adapter';
import { githubAccount, GithubAuthenticationAdapter } from './github/adapter';
import { definition as githubDefinition } from './github/definition';
import { ApiKeyAuthenticationAdapter } from '../api-key-authentication.adapter';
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

/** Only providers whose definition has an `apiKey` section. */
export const apiKeyAdapters: Readonly<Record<string, ApiKeyAuthenticationAdapter>> = Object.freeze({
    github: new ApiKeyAuthenticationAdapter(githubDefinition.apiKey, githubAccount),
});
