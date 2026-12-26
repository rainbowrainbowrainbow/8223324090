'use strict';

const { selectPromotion, checkApply, fail, money, recordUse } = require('../promotions');

// Allocate price reductions to actual fiscal units. When a fixed sum cannot be
// divided evenly, split the last units into a line one kopeck cheaper.
function allocate(lines, quote) {
    const total = lines.reduce((sum,line,i) => sum + (quote.applicable[i] ? line.eligible : 0),0);
    let cumulative=0;
    let allocated=0;
    return lines.flatMap((line,index) => {
        if (!quote.applicable[index]) return [{...line,unit:line.original}];
        cumulative += line.eligible;
        const target = Math.round(money(quote.discountAmount) * cumulative / total);
        const amount = line.amount - target + allocated;
        allocated = target;
        const qty=line.millis;
        const unit=Math.floor(amount*1000/qty);
        const remainder=amount-Math.floor(unit*qty/1000);
        if (unit<=0) fail('unit','Знижка робить позицію безкоштовною. Перевірте замовлення.');
        if (!remainder) return [{...line,unit,amount}];
        if (qty%1000) fail('fraction','Для цієї ваги знижка не ділиться на копійки. Змініть кількість.');
        return [{...line,unit,amount:unit*(qty/1000-remainder),millis:qty-remainder*1000},
            {...line,unit:unit+1,amount:(unit+1)*remainder,millis:remainder*1000}];
    });
}

async function price(client,params,lines,existing=0) {
    if (params.lock) checkApply(params.user);
    const quote=await selectPromotion(client,{...params,lines,existing,quantum:1});
    if (params.lock && (params.expectedPrice==null || money(params.expectedPrice)!==money(quote.finalPrice))) {
        fail('changed','Ціна змінилася. Застосуйте промокод ще раз.',409);
    }
    if (!quote.discountAmount || quote.source==='catalog') return {quote};
    return {quote,lines:allocate(lines,quote)};
}

async function catalog(client,params,current) {
    const rows=current.map(line=>({
        amount:Number(line.originalTotalMinor),eligible:line.product.id==='discounted_child'?0:Number(line.originalTotalMinor),
        original:Number(line.originalUnitMinor),category:line.product.category,millis:Number(line.quantityMillis),line
    }));
    const existing=current.reduce((sum,line)=>sum+Number(line.totalDiscountMinor),0);
    const {quote,lines}=await price(client,{...params,catalog:true},rows,existing);
    return {quote,lines:lines?.map(({line,unit,amount,millis},index)=>({
        ...line,index:index+1,finalUnitMinor:BigInt(unit),discountMinor:line.originalUnitMinor-BigInt(unit),
        totalMinor:BigInt(amount),quantityMillis:BigInt(millis),discount:{code:quote.code || quote.source}
    })) || current};
}

async function tickets(client,params,current) {
    const rows=current.ticketLines.map(line=>({
        original:money(line.unitPriceUah),millis:line.quantity*1000,category:'tickets',amount:money(line.subtotalUah),
        eligible:line.ticketTypeCode==='discounted_child'?0:money(line.subtotalUah),line
    }));
    const {quote,lines}=await price(client,params,rows);
    return {quote,lines:lines?.map(({line,unit,amount,millis})=>({
        ...line,quantity:millis/1000,originalUnitPriceUah:line.unitPriceUah,unitPriceUah:unit/100,subtotalUah:amount/100,
        discountCode:quote.code || quote.source
    })) || current.ticketLines};
}

async function preview(client,params) {
    if (params.items) {
        const sale=require('./catalogSaleService');
        const lines=sale.normalizeLines(params.items);
        const items=await sale.loadCatalog(client,params.businessContext,lines);
        const discounts=await sale.loadDiscounts(client,params.businessContext,params.discountCodes);
        return (await catalog(client,params,sale.quoteLines(lines,items,discounts))).quote;
    }
    const current=await require('../admissionTickets').resolveAdmissionTicketQuote({
        queryable:client,businessContext:params.businessContext,input:params.admissionTicket,now:new Date()
    });
    return (await tickets(client,params,current)).quote;
}

function request(body) {
    if (!body.promoCode && !body.promoCustomerId) return null;
    return {code:body.promoCode || '',customerId:body.promoCustomerId || null,expectedPrice:body.promoExpectedPrice};
}
function snapshot(quote) {
    if (!quote?.discountAmount || quote.source==='catalog') return {};
    return {promotion:{code:quote.code,source:quote.source,originalPrice:quote.originalPrice,discountAmount:quote.discountAmount,finalPrice:quote.finalPrice}};
}
async function reserve(client,order,params,quote) {
    if (!quote) return;
    await recordUse(client,{kind:'order',businessContext:params.businessContext,reference:order.id,customerId:params.customerId,quote});
}

module.exports={allocate,catalog,tickets,preview,request,snapshot,reserve};
