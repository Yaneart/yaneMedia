import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AppConfigModule } from '../config/config.module';
import { DatabaseModule } from '../database/database.module';
import { FriendsController } from './friends.controller';
import { FriendsSocket } from './friends.socket';
import { FriendsService } from './friends.service';

@Module({
  imports: [AuthModule, AppConfigModule, DatabaseModule],
  controllers: [FriendsController],
  providers: [FriendsService, FriendsSocket],
  exports: [FriendsService, FriendsSocket],
})
export class FriendsModule {}
