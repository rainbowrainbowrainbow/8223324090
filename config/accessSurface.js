const PUBLIC_STATIC_PAGE_EXCEPTIONS = [
    {
        path: '/invite',
        owner: 'invite',
        reason: 'Invite/onboarding entrypoint must be reachable before a signed-in CRM session.'
    },
    {
        path: '/round',
        owner: 'tasks',
        reason: 'Static shell without data: every read and action is checked by /api/location-rounds.'
    },
    {
        path: '/round-settings',
        owner: 'tasks',
        reason: 'Static shell without data: every read and change needs manage_settings in /api/location-rounds.'
    }
];

const EMBEDDED_STATIC_PAGE_EXCEPTIONS = [
    {
        path: '/embed/designs',
        parentPath: '/designs',
        owner: 'designs',
        reason: 'Embedded art-director view served from designs.html; not a standalone sidebar/page-access route.'
    },
    {
        path: '/embed/programs',
        parentPath: '/programs',
        owner: 'programs',
        reason: 'Embedded art-director view served from programs.html; not a standalone sidebar/page-access route.'
    },
    {
        path: '/embed/graduation',
        parentPath: '/graduation',
        owner: 'graduation',
        reason: 'Embedded art-director view served from graduation.html; not a standalone sidebar/page-access route.'
    }
];

const MODAL_PAGE_ACCESS_SURFACES = [];

const SIDEBAR_PAGE_ROLE_EXCEPTIONS = [
    {
        path: '/',
        owner: 'timeline',
        reason: 'Timeline page access and sidebar visibility are limited to animators and event operations management.'
    }
];

const ACCESS_SURFACE_DOC = 'docs/ACCESS_SURFACE.md';

module.exports = {
    PUBLIC_STATIC_PAGE_EXCEPTIONS,
    EMBEDDED_STATIC_PAGE_EXCEPTIONS,
    MODAL_PAGE_ACCESS_SURFACES,
    SIDEBAR_PAGE_ROLE_EXCEPTIONS,
    ACCESS_SURFACE_DOC
};
