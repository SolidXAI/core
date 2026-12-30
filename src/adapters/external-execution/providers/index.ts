import { ProviderExecution } from '../contracts';
import { atlassian } from './atlassian';
import { facebook } from './facebook';
import { github } from './github';
import { google } from './google';
import { linear } from './linear';
import { linkedin } from './linkedin';
import { microsoft } from './microsoft';
import { slack } from './slack';
import { trello } from './trello';
import { x } from './x';

/** By provider code. A provider that is not listed can be connected, but every execution is refused. */
export const providerExecutions: Readonly<Record<string, ProviderExecution>> = { google, microsoft, github, slack, facebook, linkedin, x, atlassian, trello, linear };
