export function templateIconName(contentType) {
    if (contentType.startsWith('image/'))
        return 'andromeda-template-image-symbolic';
    if (contentType.includes('spreadsheet') || contentType.includes('excel') || contentType === 'text/csv')
        return 'andromeda-template-spreadsheet-symbolic';
    if (contentType.includes('presentation') || contentType.includes('powerpoint'))
        return 'andromeda-template-presentation-symbolic';
    if (contentType.startsWith('text/') || contentType.includes('wordprocessing') ||
        contentType.includes('opendocument.text') || ['application/msword', 'application/rtf', 'application/pdf'].includes(contentType))
        return 'andromeda-template-text-symbolic';
    return 'andromeda-template-blank-symbolic';
}
