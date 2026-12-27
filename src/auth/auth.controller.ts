import { Body, Controller, Post } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AuthService } from './auth.service';

@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
  constructor(private auth: AuthService) {}

  @Post('login')
  @ApiOperation({ summary: 'Log in with an email and password' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['email', 'password'],
      properties: {
        email: { type: 'string', format: 'email', example: 'sacco@payassure.farm' },
        password: { type: 'string', format: 'password', example: 'SaccoPass123!' },
      },
    },
  })
  @ApiResponse({
    status: 200,
    description: 'Returns a signed JWT access token.',
    schema: { type: 'object', required: ['accessToken'], properties: { accessToken: { type: 'string' } } },
  })
  @ApiResponse({ status: 401, description: 'The email or password is invalid.' })
  login(@Body() body: { email: string; password: string }) {
    return this.auth.login(body.email, body.password);
  }

  @Post('register')
  @ApiOperation({ summary: 'Register a user account' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['username', 'email', 'password'],
      properties: {
        username: { type: 'string', example: 'new-farmer' },
        email: { type: 'string', format: 'email', example: 'farmer@example.com' },
        password: { type: 'string', format: 'password', example: 'StrongPass123!' },
      },
    },
  })
  @ApiResponse({
    status: 201,
    description: 'Creates a user account with the USER account role.',
    schema: {
      type: 'object',
      required: ['id', 'username', 'email', 'role'],
      properties: {
        id: { type: 'string' },
        username: { type: 'string' },
        email: { type: 'string', format: 'email' },
        role: { type: 'string', enum: ['USER'] },
      },
    },
  })
  register(@Body() body: { username: string; email: string; password: string }) {
    return this.auth.register(body.username, body.email, body.password);
  }
}
