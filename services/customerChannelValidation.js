'use strict';

const customerChannelIssue = require('../js/customer-channel-validation');

module.exports = function validateCustomerChannels(channels, primaryPhone) {
    return customerChannelIssue(channels, primaryPhone)?.message || '';
};
