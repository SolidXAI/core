import { Body, Controller, ForbiddenException, Header, HttpCode, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Auth } from '../decorators/auth.decorator';
import { AuthType } from '../enums/auth-type.enum';
import { ActiveUser } from '../decorators/active-user.decorator';
import { AgentChatTokenDto } from '../dtos/agent-chat-token.dto';
import { ActiveUserData } from '../interfaces/active-user-data.interface';
import { AgentChatService } from '../services/agent-chat.service';

@ApiTags('Agent Hub')
@ApiBearerAuth('jwt')
@Auth(AuthType.Bearer)
@Controller('agent-chat')
export class AgentChatController {
    constructor(private readonly service: AgentChatService) {}

    @Post('token')
    @HttpCode(200)
    @Header('Cache-Control', 'no-store')
    createToken(@Body() body: AgentChatTokenDto, @ActiveUser() user: ActiveUserData) {
        // An embedded portal key must never gain access to another default credential.
        if (user.portalApiKeyId) throw new ForbiddenException('This operation requires an interactive session');
        return this.service.createToken(body, user);
    }
}
