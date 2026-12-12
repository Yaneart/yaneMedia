import { describe, expect, test } from 'bun:test';

import type { PrivateProfile, ProfileSettings } from '../src/entities/profile';
import { validateRegisterForm } from '../src/features/auth-form/model/authFormValidation';
import {
  createProfileChanges,
  createProfileFormFields,
  normalizeProfileHandle,
  normalizeProfileText,
  validateProfileForm,
} from '../src/pages/profile/model/profileForm';

const profile: PrivateProfile = {
  handle: 'owner',
  displayName: 'Артём',
  avatarUrl: null,
  bio: 'Люблю кино',
  joinedAt: '2026-01-01T00:00:00.000Z',
  visibility: { ratings: false, favorites: false },
  counts: { ratings: 1, favorites: 2, reviews: 3, comments: 4 },
  email: 'owner@example.com',
  emailVerified: true,
  remainingChanges: { displayName: 2, handle: 2 },
};
const settings: ProfileSettings = {
  ratingsVisibility: 'private',
  favoritesVisibility: 'private',
};

describe('profile form', () => {
  test('normalizes text and handle exactly before comparing changes', () => {
    expect(normalizeProfileText('  Новое   имя\n')).toBe('Новое имя');
    expect(normalizeProfileHandle(' Owner_New ')).toBe('owner_new');

    const fields = createProfileFormFields(profile, settings);
    fields.displayName = '  Артём  ';
    fields.handle = ' OWNER ';
    fields.bio = ' Люблю   кино ';
    fields.ratingsPublic = true;

    expect(createProfileChanges(fields, profile, settings)).toEqual({
      profile: {},
      settings: { ratingsVisibility: 'public' },
    });
  });

  test('validates all editable identity fields locally', () => {
    expect(
      validateProfileForm({
        displayName: 'x',
        handle: 'Admin',
        bio: '<b>text</b>',
        ratingsPublic: false,
        favoritesPublic: false,
      }),
    ).toEqual({
      displayName: 'Имя должно содержать минимум 2 символа',
      handle: 'Этот адрес зарезервирован',
      bio: 'Используйте обычный текст без угловых скобок',
    });
  });

  test('keeps an untouched multiline bio out of the save payload', () => {
    const savedProfile = { ...profile, bio: 'Люблю кино\nИ сериалы' };
    const fields = createProfileFormFields(savedProfile, settings);

    expect(createProfileChanges(fields, savedProfile, settings)).toEqual({
      profile: {},
      settings: {},
    });

    fields.bio += ' тоже';
    expect(createProfileChanges(fields, savedProfile, settings).profile).toEqual({
      bio: 'Люблю кино И сериалы тоже',
    });
  });

  test('builds minimal normalized identity and privacy payloads', () => {
    const fields = createProfileFormFields(profile, settings);
    fields.displayName = ' Новое   имя ';
    fields.handle = ' New_Owner ';
    fields.bio = '';
    fields.favoritesPublic = true;

    expect(createProfileChanges(fields, profile, settings)).toEqual({
      profile: { displayName: 'Новое имя', handle: 'new_owner', bio: '' },
      settings: { favoritesVisibility: 'public' },
    });
  });

  test.each(['Артём ❤️', 'Артём ♡', 'Артём 🇦🇲', 'Артём 1️⃣'])(
    'rejects emoji and hearts in name fields: %s',
    (displayName) => {
      const fields = { ...createProfileFormFields(profile, settings), displayName, bio: 'Кино ❤️' };
      const error = 'В имени нельзя использовать эмодзи и сердечки';
      expect(validateProfileForm(fields)).toEqual({ displayName: error });
      expect(
        validateRegisterForm({
          displayName,
          email: profile.email,
          password: 'Example123',
          passwordConfirmation: 'Example123',
        }),
      ).toEqual({ displayName: error });
      expect(validateProfileForm({ ...fields, displayName: 'Артём-2 #1' })).toEqual({});
    },
  );

  test('omits exhausted identity fields while saving other edits', () => {
    const capped = { ...profile, remainingChanges: { displayName: 0, handle: 0 } };
    const fields = createProfileFormFields(capped, settings);
    fields.displayName = 'Другое имя';
    fields.handle = 'another_owner';
    fields.bio = '';

    expect(createProfileChanges(fields, capped, settings)).toEqual({
      profile: { bio: '' },
      settings: {},
    });
  });

  test('allows both identity fields with unlimited changes', () => {
    const unlimited = { ...profile, remainingChanges: { displayName: null, handle: null } };
    const fields = createProfileFormFields(unlimited, settings);
    fields.displayName = 'Новое имя';
    fields.handle = 'new_owner';

    expect(createProfileChanges(fields, unlimited, settings).profile).toEqual({
      displayName: 'Новое имя',
      handle: 'new_owner',
    });
  });
});
