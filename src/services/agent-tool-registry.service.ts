import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { ModuleRef } from '@nestjs/core';
import { EntityManager } from 'typeorm';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { SecretService } from './secret.service';
import { AgentTool } from '../entities/agent-tool.entity';
import { AgentConfigCatalogService } from './agent-config-version.service';
import { AgentToolRegistry } from '../entities/agent-tool-registry.entity';
import { AgentToolRegistryRepository } from '../repository/agent-tool-registry.repository';
import { secretKeysOf } from '../helpers/agent-tool-group-configuration';
import { changesOnlyDisplayName } from '../helpers/display-name-update';
import { CreateAgentToolRegistryDto } from '../dtos/create-agent-tool-registry.dto';
import { UpdateAgentToolRegistryDto } from '../dtos/update-agent-tool-registry.dto';

@Injectable()
export class AgentToolRegistryService extends AgentConfigCatalogService<AgentToolRegistry>{
  private readonly logger = new Logger(AgentToolRegistryService.name);

  constructor(
    @InjectEntityManager("default")
    readonly entityManager: EntityManager,
    readonly repo: AgentToolRegistryRepository,
    readonly moduleRef: ModuleRef,
    readonly secretService: SecretService,
  ) {
   super(entityManager, repo, 'agentToolRegistry', moduleRef, AgentTool, 'agentToolRegistry');
 }

  private withTrimmedSource<T extends { sourceCode?: string }>(dto: T): T {
    return typeof dto.sourceCode === 'string' ? { ...dto, sourceCode: dto.sourceCode.trim() } : dto;
  }

  private withChecksum<T extends { type?: string; sourceCode?: string; checksum?: string }>(dto: T, existing?: AgentToolRegistry): T {
    if (!['custom', 'thirdparty'].includes(dto.type ?? existing?.type)) return dto;

    // Text fields are trimmed when they are saved, so the checksum has to describe the trimmed source.
    const trimmed = this.withTrimmedSource(dto);
    const sourceCode = trimmed.sourceCode ?? existing?.sourceCode;
    if (typeof sourceCode !== 'string') return dto;

    return {
      ...trimmed,
      checksum: createHash('sha256').update(sourceCode, 'utf8').digest('hex'),
    };
  }

  private lifecycleRunner(): { python: string; runtimeRoot: string; sourceRoot?: string } {
    const binary = process.platform === 'win32' ? 'python.exe' : 'python';
    const configuredSourceRoot = process.env.AGENT_HUB_RUNTIME_PATH;
    const sourceRoot = configuredSourceRoot
      && existsSync(join(configuredSourceRoot, 'src', 'agenthub', 'tools', 'tool_lifecycle_check.py'))
      ? configuredSourceRoot
      : undefined;
    const solidxVenv = { root: join(homedir(), '.solidx', 'agenthub-venv'), sourceRoot };
    const localVenv = process.env.AGENT_HUB_RUNTIME_PATH
      ? { root: join(process.env.AGENT_HUB_RUNTIME_PATH, '.venv'), sourceRoot }
      : undefined;
    const preference = process.env.AGENT_HUB_RUNTIME_PREFERENCE?.trim().toLowerCase() || 'solidx';
    if (preference !== 'solidx' && preference !== 'local') {
      throw new ServiceUnavailableException('AGENT_HUB_RUNTIME_PREFERENCE must be "solidx" or "local".');
    }
    const candidates = (preference === 'local' ? [localVenv, solidxVenv] : [solidxVenv, localVenv])
      .filter((candidate): candidate is NonNullable<typeof candidate> => candidate !== undefined);
    for (const candidate of candidates) {
      const python = join(candidate.root, process.platform === 'win32' ? 'Scripts' : 'bin', binary);
      if (existsSync(python)) return { python, runtimeRoot: candidate.root, sourceRoot: candidate.sourceRoot };
    }
    throw new ServiceUnavailableException('AgentHub runtime virtual environment was not found.');
  }

  private lifecycleDatabaseUrl(): string {
    const options = this.entityManager.connection.options as any;
    if (options.type !== 'postgres') {
      throw new ServiceUnavailableException('Tool checks require Core to use PostgreSQL.');
    }
    if (options.url) return options.url;
    const host = String(options.host ?? 'localhost');
    const formattedHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
    const credentials = options.username
      ? `${encodeURIComponent(String(options.username))}:${encodeURIComponent(String(options.password ?? ''))}@`
      : '';
    const ssl = options.ssl ? '?sslmode=require' : '';
    return `postgresql://${credentials}${formattedHost}:${options.port ?? 5432}/${encodeURIComponent(String(options.database))}${ssl}`;
  }

  private async runLifecycleScript(request: Record<string, unknown>): Promise<Record<string, any>> {
    const runner = this.lifecycleRunner();
    const requestJson = JSON.stringify(request);
    const childEnv = {
      PATH: process.env.PATH ?? '',
      VIRTUAL_ENV: runner.runtimeRoot,
      HOME: homedir(),
      DATABASE_URL: this.lifecycleDatabaseUrl(),
      ...(process.env.SYSTEMROOT ? { SYSTEMROOT: process.env.SYSTEMROOT } : {}),
      ...(runner.sourceRoot ? { PYTHONPATH: join(runner.sourceRoot, 'src') } : {}),
    };
    return new Promise((resolve, reject) => {
      const child = spawn(runner.python, ['-m', 'agenthub.tools.tool_lifecycle_check'], {
        cwd: runner.sourceRoot ?? tmpdir(),
        env: childEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      let settled = false;
      const finish = (callback: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        callback();
      };
      const timeout = setTimeout(() => {
        child.kill('SIGKILL');
        finish(() => reject(new ServiceUnavailableException('Tool check exceeded the 20 second limit.')));
      }, 20_000);
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        stdout += chunk;
        if (stdout.length > 2_000_000) child.kill('SIGKILL');
      });
      child.stderr.on('data', (chunk: string) => {
        if (stderr.length < 2_000_000) stderr += chunk.slice(0, 2_000_000 - stderr.length);
      });
      child.on('error', (error) => finish(() => reject(new ServiceUnavailableException(`Could not start AgentHub tool checker: ${error.message}`))));
      child.on('close', (code) => finish(() => {
        if (stdout.length > 2_000_000) {
          reject(new BadRequestException('Tool check response was too large.'));
          return;
        }
        try {
          const result = JSON.parse(stdout.trim());
          if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Invalid response');
          resolve(result);
        } catch {
          reject(new ServiceUnavailableException(`AgentHub tool checker returned an invalid response${code === 0 ? '' : ` (exit ${code})`}. ${stderr.slice(0, 500)}`));
        }
      }));
      child.stdin.end(requestJson);
    });
  }

  /** Runs the tool's init with the secrets of its group's settings. */
  async checkTool(id: number, checksum: string) {
    const tool = await this.repo.findOne({ where: { id }, relations: { toolGroup: true } });
    if (!tool) throw new NotFoundException(`Tool ${id} was not found.`);
    if (!['custom', 'thirdparty'].includes(tool.type)) throw new BadRequestException('Only custom and third-party tools can be checked.');
    const currentChecksum = createHash('sha256').update(tool.sourceCode ?? '', 'utf8').digest('hex');
    if (!checksum || checksum !== currentChecksum) throw new ConflictException('Tool source changed. Save the tool again before running checks.');

    const requiredSecrets = secretKeysOf(tool.toolGroup?.configurationSchema, tool.toolGroup?.configurationValues);
    const resolvedSecrets = await this.secretService.resolveAvailable(requiredSecrets);
    const missingSecrets = requiredSecrets.filter((key) => !(key in resolvedSecrets));
    if (missingSecrets.length) {
      return {
        toolId: id, checksum,
        init: { status: 'failed', message: 'Configure all required active secrets before initializing this tool.', requiredSecrets, missingSecrets },
      };
    }

    const secretValues = Object.fromEntries(Object.entries(resolvedSecrets).map(([key, value]) => [
      key, typeof value === 'string' ? value : JSON.stringify(value),
    ]));
    const init = await this.runLifecycleScript({ tool_id: id, checksum, secret_values: secretValues });
    return {
      toolId: id, checksum,
      init: {
        status: init.success === true ? 'passed' : 'failed',
        message: String(init.message || (init.success ? 'Initialization check passed.' : 'Initialization check failed.')),
        requiredSecrets, missingSecrets,
      },
    };
  }

  override async create(createDto: CreateAgentToolRegistryDto, files: Express.Multer.File[] = [], solidRequestContext: any = {}): Promise<AgentToolRegistry> {
    return super.create(this.withChecksum({ ...createDto, status: 'inactive', lastLoadError: null }), files, solidRequestContext);
  }

  override async createMany(createDtos: CreateAgentToolRegistryDto[], solidRequestContext: any = {}): Promise<AgentToolRegistry[]> {
    return super.createMany(createDtos.map((dto) => this.withChecksum({ ...dto, status: 'inactive', lastLoadError: null })), solidRequestContext);
  }

  override async insertMany(createDtos: CreateAgentToolRegistryDto[], filesArray: Express.Multer.File[][] = [], solidRequestContext: any = {}): Promise<AgentToolRegistry[]> {
    return super.insertMany(createDtos.map((dto) => this.withChecksum({ ...dto, status: 'inactive', lastLoadError: null })), filesArray, solidRequestContext);
  }

  override async update(
    id: number,
    dtoAsSent: UpdateAgentToolRegistryDto,
    files: Express.Multer.File[] = [],
    isPartialUpdate = false,
    solidRequestContext: any = {},
    isUpdate = false,
  ): Promise<AgentToolRegistry> {
    // Sent on as it is: a checksum added here would make it look like a change to the tool.
    if (changesOnlyDisplayName(dtoAsSent, isPartialUpdate, files)) {
      return super.update(id, dtoAsSent, files, isPartialUpdate, solidRequestContext, isUpdate);
    }
    const updateDto = this.withTrimmedSource(dtoAsSent);
    const existing = await this.repo.findOne({ where: { id }, relations: { toolGroup: true } });
    const changed = existing && ['sourceCode', 'name', 'type', 'description'].some(
      (key) => updateDto[key] !== undefined && updateDto[key] !== existing[key],
    );
    if (!changed && updateDto.status === 'active' && existing?.status !== 'active'
        && existing && ['custom', 'thirdparty'].includes(existing.type)) {
      const checkedChecksum = createHash('sha256').update(existing.sourceCode ?? '', 'utf8').digest('hex');
      if (updateDto.checksum !== checkedChecksum) {
        throw new ConflictException('Tool source changed after checks. Run the initialization check again.');
      }
      if (existing.toolGroup?.configured === false) {
        throw new BadRequestException(`Configure the tool group "${existing.toolGroup.title}" before publishing this tool.`);
      }
    }
    const dto = changed ? { ...updateDto, status: 'inactive', lastLoadError: null } : updateDto;
    return super.update(id, this.withChecksum(dto, existing ?? undefined), files, isPartialUpdate, solidRequestContext, isUpdate);
  }


}
