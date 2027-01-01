import { Controller, Get } from '@nestjs/common';
import { PartyRole } from '@prisma/client';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PrismaService } from '../common/prisma.service';

@ApiTags('Parties')
@Controller('parties')
export class PublicSaccosController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('saccos')
  @ApiOperation({ summary: 'List existing SACCOs' })
  @ApiOkResponse({ description: 'Public SACCO IDs and names.' })
  list() {
    return this.prisma.party.findMany({
      where: { role: PartyRole.SACCO },
      select: { id: true, name: true },
    });
  }
}
