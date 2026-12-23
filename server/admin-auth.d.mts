export function passwordHash(password:unknown):Promise<string>;
export function checkPassword(password:unknown,hash:unknown):Promise<boolean>;
