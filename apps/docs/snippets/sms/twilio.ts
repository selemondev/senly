import { twilio } from "@senlys/sms/twilio";

export const sms = twilio({ from: process.env.SMS_FROM! });
