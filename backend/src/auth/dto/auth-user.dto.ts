export class AuthUserDto {
  displayName!: string;
  email!: string | null;
  accountKey?: string;
  createdAt!: string;
  canManagePlaybackAds?: true;
}
