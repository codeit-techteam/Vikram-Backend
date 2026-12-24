import { getCustomerOrderStatusLabel } from './customer-delivery.util';

describe('customer order status labels', () => {
  it('does not call a newly placed order confirmed', () => {
    expect(getCustomerOrderStatusLabel('PENDING')).toBe('Order Placed');
    expect(getCustomerOrderStatusLabel('CONFIRMED')).toBe('Confirmed');
  });
});
