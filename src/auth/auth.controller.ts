import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBadRequestResponse, ApiBearerAuth, ApiBody, ApiForbiddenResponse, ApiOperation, ApiResponse, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthenticatedParty } from './auth-context';
import { AuthService } from './auth.service';
import { ChangePasswordDto } from './change-password.dto';
import { ForgotPasswordDto, ResetPasswordDto } from './password-reset.dto';
import { JwtAuthGuard } from './jwt-auth.guard';

interface AuthenticatedRequest extends Request {
  user: AuthenticatedParty;
}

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
    description: 'Returns signed JWT access and refresh tokens and the linked Party role/status.',
    schema: {
      type: 'object',
      required: ['accessToken', 'refreshToken', 'expiresIn', 'refreshExpiresIn', 'mustChangePassword', 'user'],
      properties: {
        accessToken: { type: 'string' },
        refreshToken: { type: 'string' },
        expiresIn: { type: 'integer', example: 600 },
        refreshExpiresIn: { type: 'integer', example: 1800 },
        mustChangePassword: { type: 'boolean', example: false },
        user: {
          type: 'object',
          required: ['id', 'name', 'role', 'status', 'partyId', 'ownerStatus', 'home'],
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            role: { type: 'string', enum: ['SACCO', 'TRACTOR_OWNER', 'DRIVER', 'USER', 'ADMIN', 'SUPER_ADMIN'] },
            status: { type: 'string', enum: ['ACTIVE', 'PENDING', 'REJECTED', 'SUSPENDED'] },
            partyId: { type: 'string', nullable: true },
            ownerStatus: { type: 'string', enum: ['APPROVED', 'PENDING', 'REJECTED', 'SUSPENDED'], nullable: true },
            home: { type: 'string', enum: ['sacco', 'owner', 'driver', 'pending', 'not_allowed'] },
          },
        },
      },
    },
  })
  @ApiUnauthorizedResponse({
    description: 'INVALID_EMAIL or WRONG_PASSWORD. The response body includes errorCode and message.',
  })
  @ApiForbiddenResponse({
    description: 'ACCOUNT_INACTIVE. The response body includes errorCode and message.',
  })
  @HttpCode(HttpStatus.OK)
  login(@Body() body: { email: string; password: string }) {
    return this.auth.login(body.email, body.password);
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get the authenticated Party profile' })
  @ApiResponse({
    status: 200,
    description: 'Returns the authenticated account and linked Party profile.',
    schema: {
      type: 'object',
      required: [
        'id', 'username', 'email', 'name', 'role', 'status', 'partyId',
        'ownerStatus', 'home', 'phone', 'nationalId', 'payoutNumber', 'mustChangePassword',
      ],
      properties: {
        id: { type: 'string' },
        username: { type: 'string' },
        email: { type: 'string', format: 'email' },
        name: { type: 'string' },
        role: { type: 'string', enum: ['SACCO', 'TRACTOR_OWNER', 'DRIVER'] },
        status: { type: 'string', enum: ['ACTIVE', 'PENDING', 'REJECTED', 'SUSPENDED'] },
        partyId: { type: 'string' },
        ownerStatus: { type: 'string', enum: ['APPROVED', 'PENDING', 'REJECTED', 'SUSPENDED'], nullable: true },
        home: { type: 'string', enum: ['sacco', 'owner', 'driver', 'pending', 'not_allowed'] },
        phone: { type: 'string' },
        nationalId: { type: 'string', nullable: true },
        payoutNumber: { type: 'string' },
        mustChangePassword: { type: 'boolean' },
      },
    },
  })
  @ApiUnauthorizedResponse({ description: 'The bearer token is missing, invalid or revoked.' })
  @ApiForbiddenResponse({ description: 'The authenticated account does not have an eligible Party role.' })
  @ApiResponse({ status: 404, description: 'The linked Party profile is unavailable or does not match the authenticated session.' })
  getProfile(@Req() request: AuthenticatedRequest) {
    return this.auth.getProfile(request.user.sub, request.user.partyId, request.user.partyRole);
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
  @ApiResponse({ status: 409, description: 'The email or username is already registered.' })
  register(@Body() body: { username: string; email: string; password: string; payoutNumber?: string }) {
    return this.auth.register(body.username, body.email, body.password, body.payoutNumber);
  }

  @Post('forgot-password')
  @ApiOperation({ summary: 'Send a password reset OTP to the account email' })
  @ApiBody({ type: ForgotPasswordDto })
  @ApiResponse({
    status: 200,
    description: 'Returns the same response whether or not the email belongs to an account.',
    schema: { type: 'object', properties: { message: { type: 'string' } } },
  })
  @ApiResponse({ status: 503, description: 'Password reset email is not configured or could not be delivered.' })
  @HttpCode(HttpStatus.OK)
  forgotPassword(@Body() body: ForgotPasswordDto) {
    return this.auth.requestPasswordReset(body.email);
  }

  @Post('reset-password')
  @ApiOperation({ summary: 'Reset a password using the emailed OTP' })
  @ApiBody({ type: ResetPasswordDto })
  @ApiResponse({ status: 200, description: 'The password was reset and existing access tokens were revoked.' })
  @ApiBadRequestResponse({ description: 'The OTP format or new password is invalid.' })
  @ApiUnauthorizedResponse({ description: 'The OTP is invalid, expired, or has been used too many times.' })
  @HttpCode(HttpStatus.OK)
  resetPassword(@Body() body: ResetPasswordDto) {
    return this.auth.resetPassword(body.email, body.otp, body.newPassword);
  }

  @Post('logout')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Log out and revoke all active sessions for this account' })
  @ApiResponse({ status: 200, description: 'The current account sessions were revoked.' })
  @ApiUnauthorizedResponse({ description: 'The bearer token is missing, invalid or revoked.' })
  @HttpCode(HttpStatus.OK)
  logout(@Req() request: AuthenticatedRequest, @Body() body: { refreshToken?: string } = {}) {
    return this.auth.logout(
      request.user.sub,
      request.user.tokenVersion,
      request.user.jti,
      body.refreshToken,
    );
  }

  @Post('refresh')
  @ApiOperation({ summary: 'Exchange a valid refresh token for a new access/refresh token pair' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['refreshToken'],
      properties: { refreshToken: { type: 'string' } },
    },
  })
  @ApiResponse({ status: 200, description: 'Returns a new access token and rotated refresh token.' })
  @ApiUnauthorizedResponse({ description: 'The refresh token is missing, invalid, expired or revoked.' })
  @HttpCode(HttpStatus.OK)
  refresh(@Body() body: { refreshToken: string }) {
    return this.auth.refresh(body.refreshToken);
  }

  @Post('change-password')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Change the password for the authenticated account' })
  @ApiBody({ type: ChangePasswordDto })
  @ApiResponse({ status: 200, description: 'Password changed; all active sessions were revoked.' })
  @ApiBadRequestResponse({ description: 'The new password is too short or unchanged.' })
  @ApiUnauthorizedResponse({ description: 'The bearer token or current password is invalid.' })
  @ApiForbiddenResponse({ description: 'The account is inactive.' })
  @HttpCode(HttpStatus.OK)
  changePassword(@Body() body: ChangePasswordDto, @Req() request: AuthenticatedRequest) {
    return this.auth.changePassword(request.user.sub, body.currentPassword, body.newPassword);
  }
}
