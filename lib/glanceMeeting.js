import {eventDetails} from './eventDetails.js';

export async function lookupEventDetails(id, cancellable, {
    load = () => Promise.all([import('gi://EDataServer?version=1.2'), import('gi://ECal?version=2.0')]),
    registry = async EDataServer => (await import('./widgets/contactsData.js')).sourceRegistry(EDataServer),
} = {}) {
    const parts = id.split('\n');
    const [sourceUid, eventUid, recurrenceId] = parts;
    if (parts.length !== 3 || !sourceUid || !eventUid)
        return null;
    const [{default: EDataServer}, {default: ECal}] = await load();
    if (cancellable.is_cancelled())
        return null;
    const sources = await registry(EDataServer);
    if (cancellable.is_cancelled())
        return null;
    const source = sources.ref_source(sourceUid);
    if (!source)
        return null;

    const client = await new Promise((resolve, reject) => {
        ECal.Client.connect(source, ECal.ClientSourceType.EVENTS, 5, cancellable, (_object, result) => {
            try { resolve(ECal.Client.connect_finish(result)); } catch (error) { reject(error); }
        });
    });
    if (cancellable.is_cancelled())
        return null;

    const getObject = rid => new Promise((resolve, reject) => {
        client.get_object(eventUid, rid, cancellable, (object, result) => {
            try {
                resolve(object.get_object_finish(result)[1]);
            } catch (error) {
                if (error.matches?.(ECal.Client.error_quark(), ECal.ClientError.OBJECT_NOT_FOUND))
                    resolve(null);
                else
                    reject(error);
            }
        });
    });
    let component = await getObject(recurrenceId || null);
    if (!component && recurrenceId && !cancellable.is_cancelled())
        component = await getObject(null);
    return component && !cancellable.is_cancelled() ? eventDetails(component.as_ical_string()) : null;
}
