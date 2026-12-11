import { Injectable, Logger } from '@nestjs/common';

import { RabbitMqSubscriber } from 'src/services/queues/rabbitmq-subscriber.service';
import { QueueMessage } from 'src/interfaces/mq';
import { MqMessageService } from '../../services/mq-message.service';
import { MqMessageQueueService } from '../../services/mq-message-queue.service';
import { QueuesModuleOptions } from "../../interfaces";
import chatterQueueOptions from './chatter-queue-options';
import { AuditQueuePayload } from '../../interfaces';
import { ChatterMessageService } from 'src/services/chatter-message.service';

@Injectable()
export class ChatterQueueSubscriberRabbitmq extends RabbitMqSubscriber<AuditQueuePayload> {
    private readonly chatterLogger = new Logger(ChatterQueueSubscriberRabbitmq.name);

    constructor(
        readonly mqMessageService: MqMessageService,
        readonly mqMessageQueueService: MqMessageQueueService,
        private readonly chatterMessageService: ChatterMessageService,
    ) {
        super(mqMessageService, mqMessageQueueService);
    }

    options(): QueuesModuleOptions {
        return {
            ...chatterQueueOptions
        }
    }

    async subscribe(message: QueueMessage<AuditQueuePayload>) {
        const p = message.payload;
        this.chatterLogger.debug(`Audit event ${p.eventType} ${p.modelName}#${p.entityId}`);

        switch (p.eventType) {
            case 'insert':
                await this.chatterMessageService.postAuditMessageOnInsert(p.after, p.modelName, false, p.userId, p.occurredAt);
                break;
            case 'update':
                await this.chatterMessageService.postAuditMessageOnUpdate(
                    p.after,
                    p.modelName,
                    p.before,
                    (p.updatedColumnNames ?? []).map(n => ({ propertyName: n })),
                    false,
                    p.userId,
                    p.occurredAt,
                );
                break;
            case 'delete':
                await this.chatterMessageService.postAuditMessageOnDelete(p.modelName, p.before, false, p.userId, p.occurredAt);
                break;
        }
    }
}
