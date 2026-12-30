import { BadRequestException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { providerExecutions } from '../adapters/external-execution/providers';
import { ExternalConnection } from '../entities/external-connection.entity';
import { slugPattern } from './external-connection-permissions';

/** A provider agents can use: one with operations. Others can be connected, but every call to them is refused. */
export const isUsableProviderCode = (code: unknown): code is string => typeof code === 'string' && Object.prototype.hasOwnProperty.call(providerExecutions, code);
export const isConnectionSlug = (slug: unknown): slug is string => typeof slug === 'string' && slug.length <= 80 && slugPattern.test(slug);

/**
 * The shared connection with this slug. A missing connection, someone's personal one and one of another provider get the
 * same answer, so that a personal connection cannot be discovered here.
 */
export async function requireSharedConnection(m: EntityManager, slug: unknown, providerCode: string, label: string): Promise<ExternalConnection> {
    const connection = isConnectionSlug(slug)
        ? await m.getRepository(ExternalConnection).findOne({ where: { slug, ownershipType: 'shared' }, relations: ['provider'] }) : null;
    if (!connection || connection.ownershipType !== 'shared' || connection.provider?.code !== providerCode) {
        throw new BadRequestException(`${label} must be the slug of a shared ${providerCode} connection.`);
    }
    return connection;
}
