/** Central fail-closed gate for scoped keys. Legacy env keys retain their contract.
 * Never infer write access from read access, or from an unreviewed route prefix.
 * Owner-only key management, settings, fulfilment setup and worker ticks are absent.
 */
import {hasScope, type Scope} from './agent-key-scopes.ts';
export const SCOPED_ROUTES: readonly {method:string; path:RegExp; scopes:readonly Scope[]}[] = [
 {method:'GET',path:/^\/api\/home(?:\/guide|\/update)?$/,scopes:['settings:read']},
 {method:'GET',path:/^\/api\/events(?:\/stats)?$/,scopes:['events:read']},
 {method:'GET',path:/^\/api\/crm\/(?:analytics|funnel)$/,scopes:['leads:read']},
 {method:'GET',path:/^\/api\/crm\/(?:products|orders|invoices|engagements)$/,scopes:['money:read']},
 {method:'GET',path:/^\/api\/crm\/engagements\/[0-9a-f-]{36}\/deliverables$/,scopes:['money:read']},
 {method:'POST',path:/^\/api\/crm\/(?:products|invoices|engagements(?:\/from-deal)?)$/,scopes:['money:write']},
 {method:'PATCH',path:/^\/api\/crm\/(?:products|invoices|engagements)$/,scopes:['money:write']},
 {method:'POST',path:/^\/api\/crm\/engagements\/[0-9a-f-]{36}\/deliverables$/,scopes:['money:write']},
 {method:'PATCH',path:/^\/api\/crm\/engagements\/[0-9a-f-]{36}\/deliverables$/,scopes:['money:write']},
 {method:'POST',path:/^\/api\/crm\/checkout$/,scopes:['money:checkout','money:write']},
 // Social calendar for a publishing employee. Reading needs content:read.
 // social:write drafts, edits, uploads media and schedules. Publish-now,
 // delete, the worker tick and connecting or removing accounts are absent.
 {method:'GET',path:/^\/api\/social\/(?:accounts|posts)$/,scopes:['content:read']},
 {method:'GET',path:/^\/api\/social\/posts\/[0-9a-f-]{36}$/,scopes:['content:read']},
 {method:'POST',path:/^\/api\/social\/(?:posts|upload)$/,scopes:['social:write']},
 {method:'PATCH',path:/^\/api\/social\/posts\/[0-9a-f-]{36}$/,scopes:['social:write']},
 // Email reports and the send preflight. Both only read; nothing is sent.
 {method:'GET',path:/^\/api\/crm\/sends$/,scopes:['leads:read']},
 {method:'GET',path:/^\/api\/crm\/workflows\/[0-9a-f-]{36}\/preflight$/,scopes:['leads:read']},
];
export function scopedRouteAllowed(method:string,path:string,scopes:readonly string[]):boolean {
 if(scopes.includes('*')) return true;
 return SCOPED_ROUTES.some(r=>r.method===method.toUpperCase() && r.path.test(path) && r.scopes.some(s=>hasScope(scopes,s)));
}
