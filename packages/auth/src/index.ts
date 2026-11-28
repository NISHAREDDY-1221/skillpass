import * as jwt from 'jsonwebtoken';

export type UserRole =
  | 'TRAINING_CENTER_ADMIN'
  | 'DISTRICT_OFFICER'
  | 'QUALITY_REVIEWER'
  | 'STATE_OFFICER'
  | 'CANDIDATE'
  | 'PARTNER';

export interface TokenPayload {
  userId: string;
  email: string;
  role: UserRole;
  districtId?: string;
  centerId?: string;
  partnerId?: string;
}

const DEFAULT_SECRET = process.env.JWT_SECRET || 'super_secret_skillpass_jwt_key_development_32chars_min';

export function signToken(payload: TokenPayload, secret = process.env.JWT_SECRET || DEFAULT_SECRET, expiresIn: any = '8h'): string {
  return (jwt as any).sign(payload, secret, { expiresIn });
}

export function verifyToken(token: string, secret = process.env.JWT_SECRET || DEFAULT_SECRET): TokenPayload {
  return (jwt as any).verify(token, secret) as TokenPayload;
}
