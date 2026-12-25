import {packageLimits,tableTypes} from './module-package.mjs';
export function moduleRules(){
  return {
    package:{...packageLimits,manifest:['module.json','config.json','manifest.json','manifest/config.json'],
      scope:'Private ZIP only. Use a lowercase hyphenated id, version, public=false and visibility=hidden.',
      workspace:'Use module.json and site/, admin/, drawers/, api/. Templates are non-executable.',
      update:'Inspect offline, then preview. Only update a site-owned private module after approval and backups. Pass currentVersion as expectedVersion and package.sha256 as expectedSha256. Never retry uncertain writes automatically.'},
    moduleTables:{limit:12,maxColumns:32,types:tableTypes,key:'Name a key64 primary column. Table and column identifiers must match ^[a-z][a-z0-9_]{0,30}$.',
      example:{scores:{key:'player',columns:{player:'key64',points:'counter'}}}},
    hostBound:{example:{player:{hostBound:true,file:'api/player.php',public:false,csrf:true,methods:['POST']}},
      restrictions:'Only private modern modules. Verify the signed-in user and authorization in the action. All server validation still applies.'},
    templates:{format:'Public Zonely DSL or HTML',phpAllowed:false},
    api:{directory:'api/',extension:'.php',database:'Use the supplied moduleDb object and prepared statements',
      publicRead:'Declare public=true and methods=[GET] for public data',
      write:'Require a signed-in authorized account, POST and CSRF validation',
      blocked:['shell/process execution','eval/include/require','network and cURL','filesystem and environment access',
        'dynamic calls and function aliases','runtime-limit changes','sleep and delay functions'],
      runtime:{existingControllerSeconds:8,existingControllerMemoryMiB:64,
        boundary:'Static validation and PHP budgets. This is not operating-system process isolation.'}},
    sftp:{scope:'modules',root:'/Modules',package:'<module-id>/package.zip',
      source:'<module-id>/source/',apiSourceExtension:'.php.txt',
      restoreNames:'Every original .php file is exported as .php.txt. Restore its .php name only inside the rebuilt ZIP.',
      edits:'Source edits remain drafts. Rebuild the ZIP and use validated module upload/apply.',
      conflicts:'Exports retain modified drafts and return conflicts for review.'},
    adminPages:{
      route:'Discover the module-specific canonical route in the native Route Filters catalog before linking a sidebar item.',
      alias:'Use route.alias only for a registered admin route. Preserve its parameters and verify the catalog readback.',
      missingRoute:'A module template or successful ZIP application does not register a route. If the canonical module route is missing, report that the host needs a module page registration facility. Do not alias an unrelated native page.',
      sidebar:'Use a supported admin navigation extension after verifying the dedicated admin page and its permission.',
      table:'Use the existing Zonely admin DataTables bundle. Verify the sidebar opens the page and a real record appears.'
    },
    placement:{
      admin:'Use a dedicated /admin/addons/<module-id> or /admin/<module-id> page and a sidebar link in the existing related admin group. Pass adminPage to zonely_module_install and verify with zonely_module_admin_check.',
      unsupported:'If the dedicated route or supported sidebar integration is unavailable, report it as incomplete. Never place the admin screen in Özel Sayfalar, on the homepage, in another admin page, or behind a public page query parameter.',
      player:'Create or edit the requested player-facing page only. Add a public menu link only when the requested navigation calls for it. Never use this page to manage the module.',
      homepage:'Edit the homepage only when the request explicitly calls for a homepage section. Use the existing theme content and render the page to verify placement.',
      verification:'Installation and page placement are separate outcomes. Confirm the dedicated route, module content marker, sidebar label and requested DataTable before reporting the admin page ready.'
    },
    flow:['Read existing module state and target theme','Build and inspect a ZIP',
      'Upload through the module endpoint','Apply to the authorized domain/theme',
      'Read the module API and page result','Add its menu entry after successful verification'],
    upload:{legacyField:'archive',workspaceField:'module_zip',tool:'zonely_module_install',visibility:'hidden',
      workspaceSession:'The installer obtains a fresh Workspace CSRF token before upload. No user-supplied token is required.',
      workspaceLegacyPackage:'Use config.json, templates/, admin_templates/ and the supported module_api/ directory for legacy template modules.'},
    failures:{bad_extension:'Check the documented upload action and multipart field. If they match, verify the server supports module ZIP uploads.',
      pattern_match_php_tag:'Use the module ZIP endpoint. Keep the request WAF enabled.',
      dynamicResponse:'Use a named JSON response helper; dynamic closure calls may be blocked. Keep captured JSON below 200,000 bytes.',
      applicationError:'Read installed state before retrying. Acknowledgement alone does not prove the API or page works.'}
  };
}
