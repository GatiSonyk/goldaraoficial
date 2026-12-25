export function passwordHash(password:unknown):Promise<string>;
export function checkPassword(password:unknown,hash:unknown):Promise<boolean>;

export const MASTER_ROLE:'master';
export function normalizeMasterEmail(value:unknown):string;
export function resolveAdminCredentials(env:Record<string,string|undefined>,prefix?:string):{username:string,passwordHash:string,emailLogin:boolean};
