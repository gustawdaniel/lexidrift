import jwt from 'jsonwebtoken';
import dayjs from 'dayjs';
import {config} from '../config';

// JWT aplikacji. lexify i vocalize weryfikują ten sam podpis i issuer (api.lexidrift.com).
const issuer = 'api.lexidrift.com';

export interface TokenUser {
    id: string;
    email: string;
    roles: string[];
}

export function tokenizeUser(user: TokenUser): string {
    return jwt.sign({sub: user.id, email: user.email, iss: issuer, roles: user.roles, exp: dayjs().add(1, 'month').unix()}, config.JWT_SECRET);
}
