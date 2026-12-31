import { IExternalAuthenticationAdapter } from '../interfaces';
import { GoogleAuthenticationAdapter } from './google/adapter';
import { MicrosoftAuthenticationAdapter } from './microsoft/adapter';
import { LinkedinAuthenticationAdapter } from './linkedin/adapter';
import { FacebookAuthenticationAdapter } from './facebook/adapter';
import { XAuthenticationAdapter } from './x/adapter';
import { githubAccount, GithubAuthenticationAdapter } from './github/adapter';
import { definition as githubDefinition } from './github/definition';
import { ApiKeyAuthenticationAdapter } from '../api-key-authentication.adapter';
import { definition as slackDefinition } from './slack/definition';
import { slackAccount, SlackAuthenticationAdapter } from './slack/adapter';
import { definition as atlassianDefinition } from './atlassian/definition';
import { atlassianAccount, AtlassianAuthenticationAdapter } from './atlassian/adapter';
import { definition as trelloDefinition } from './trello/definition';
import { trelloAccount, TrelloAuthenticationAdapter } from './trello/adapter';
import { definition as linearDefinition } from './linear/definition';
import { linearAccount, LinearAuthenticationAdapter } from './linear/adapter';

export const builtInAdapters: Readonly<Record<string, IExternalAuthenticationAdapter>> = Object.freeze({
    google: new GoogleAuthenticationAdapter(),
    microsoft: new MicrosoftAuthenticationAdapter(),
    linkedin: new LinkedinAuthenticationAdapter(),
    facebook: new FacebookAuthenticationAdapter(),
    x: new XAuthenticationAdapter(),
    github: new GithubAuthenticationAdapter(),
    slack: new SlackAuthenticationAdapter(),
    atlassian: new AtlassianAuthenticationAdapter(),
    trello: new TrelloAuthenticationAdapter(),
    linear: new LinearAuthenticationAdapter(),
});

/** Only providers whose definition has an `apiKey` section. */
export const apiKeyAdapters: Readonly<Record<string, ApiKeyAuthenticationAdapter>> = Object.freeze({
    github: new ApiKeyAuthenticationAdapter(githubDefinition.apiKey, githubAccount),
    slack: new ApiKeyAuthenticationAdapter(slackDefinition.apiKey, slackAccount),
    atlassian: new ApiKeyAuthenticationAdapter(atlassianDefinition.apiKey, atlassianAccount),
    trello: new ApiKeyAuthenticationAdapter(trelloDefinition.apiKey, trelloAccount),
    linear: new ApiKeyAuthenticationAdapter(linearDefinition.apiKey, linearAccount),
});
