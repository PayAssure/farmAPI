import { ApiProperty } from '@nestjs/swagger';
import { IsString, MinLength } from 'class-validator';

export class ChangePasswordDto {
  @ApiProperty({ format: 'password', example: 'CurrentPass123!' })
  @IsString()
  currentPassword!: string;

  @ApiProperty({ format: 'password', minLength: 8, example: 'NewStrongPass123!' })
  @IsString()
  @MinLength(8)
  newPassword!: string;
}
