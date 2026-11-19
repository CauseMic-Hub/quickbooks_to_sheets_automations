/**
 * Node re-export of the pure QuickBooks transform.
 * Apps Script loads shared/qbo-transform.js into the global scope.
 * This file must not declare those functions again.
 */
if (typeof module !== 'undefined') {
  module.exports = require('./qbo-transform.js');
}
