"use strict";
function safeUrl(value){try{const parsed=new URL(String(value||''),'https://internal.invalid');return parsed.origin==='https://internal.invalid'?parsed.pathname:parsed.origin+parsed.pathname;}catch(e){return '[invalid URL]';}}
function scrubTelemetry(event){
 if(event.request){delete event.request.data;delete event.request.cookies;delete event.request.headers;delete event.request.query_string;if(event.request.url)event.request.url=safeUrl(event.request.url);}
 if(event.user){const id=event.user.id;event.user=id?{id}:{};}
 if(event.tags?.url)event.tags.url=safeUrl(event.tags.url);
 for(const breadcrumb of event.breadcrumbs||[]){if(breadcrumb.data){delete breadcrumb.data.body;delete breadcrumb.data.request_body;delete breadcrumb.data.response_body;delete breadcrumb.data.headers;if(breadcrumb.data.url)breadcrumb.data.url=safeUrl(breadcrumb.data.url);}}
 return event;
}
module.exports={safeUrl,scrubTelemetry};
