'use strict';

const { error, textField } = require('./secretSanta');

async function directory(properties, calledMethod = 'getWarehouses') {
    try {
        const response = await fetch('https://api.novaposhta.ua/v2.0/json/', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(6000),
            body: JSON.stringify({ modelName: 'Address', calledMethod, methodProperties: properties })
        });
        const result = await response.json();
        if (!response.ok || !result.success || !Array.isArray(result.data)) throw Error();
        if (calledMethod === 'searchSettlements') {
            return { cities: (result.data[0]?.Addresses || []).filter(city => city.Warehouses && city.DeliveryCity)
                .map(city => ({ name: city.Present, ref: city.DeliveryCity })) };
        }
        const points = result.data.filter(row => row.WarehouseStatus === 'Working' && row.Ref && row.Description)
            .map(row => ({ ref: row.Ref, point: [row.CityDescription, row.Description].join(', ') }));
        return { points, hasMore: result.data.length === Number(properties.Limit) };
    } catch {
        throw error(503, 'Довідник Нової пошти тимчасово недоступний. Спробуйте ще раз.');
    }
}

function cities(query) {
    const name = textField(query, 80, 'Населений пункт');
    if (name.length < 2) return { cities: [] };
    return directory({ CityName: name, Limit: 15, Page: 1 }, 'searchSettlements');
}

function points(city, number = '', page = 1, cityRef, locker, query) {
    const name = textField(city, 80, 'Населений пункт', !cityRef);
    const term = textField(query, 80, 'Номер або вулиця', false);
    if (typeof number !== 'string' || !/^\d{0,6}$/.test(number)) throw error(400, 'Введіть номер відділення або поштомата.');
    if (!Number.isInteger(page) || page < 1 || page > 1000) throw error(400, 'Невірна сторінка довідника.');
    if (cityRef && !/^[a-f0-9-]{36}$/i.test(cityRef)) throw error(400, 'Оберіть населений пункт зі списку.');
    return directory({ ...(cityRef ? { CityRef: cityRef } : { CityName: name }),
        ...(locker === true ? { TypeOfWarehouseRef: 'f9316480-5f2d-425d-bc2c-ac7cd29decf0' } : {}), ...(/^\d{1,6}$/.test(term || number) ? { WarehouseId: term || number } : term ? { FindByString: term } : {}), Page: String(page), Limit: '12' });
}

async function shipping(event, input) {
    if (!event.postal) return null;
    const name = textField(input.shippingName, 120, 'ПІБ отримувача');
    const phone = textField(input.shippingPhone, 24, 'Телефон').replace(/[\s()-]/g, '');
    if (!/^(?:\+?38)?0\d{9}$/.test(phone)) throw error(400, 'Вкажіть український мобільний номер.');
    const ref = textField(input.shippingRef, 36, 'Пункт Нової пошти');
    if (!/^[a-f0-9-]{36}$/i.test(ref)) throw error(400, 'Оберіть пункт зі списку.');
    const item = (await directory({ Ref: ref, Limit: '1' })).points.find(row => row.ref === ref);
    if (!item) throw error(400, 'Пункт більше недоступний. Оберіть інший.');
    return { name, phone: '+38' + phone.slice(-10), ...item };
}

module.exports = { cities, points, shipping };
