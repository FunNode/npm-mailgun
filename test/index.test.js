/* eslint-env mocha */
const chai = require('chai');
const { expect } = chai;
const https = require('https');
const sinon = require('sinon');

chai.use(require('sinon-chai'));
chai.use(require('chai-as-promised'));

describe('Mailer', () => {
  const domain = 'domain';
  const key = 'key';
  const live = true;
  const time_interval = 0;
  let sandbox;
  let message;
  let fetch;
  let Mailer;
  let mailer;

  function delay (ms) {
    return new Promise((res) => setTimeout(res, ms));
  }

  function answer (status, text) {
    return { ok: status >= 200 && status < 300, status, text: async () => text };
  }

  // The form fields of the nth message posted to Mailgun
  function posted (n = 0) {
    return fetch.args[n][1].body;
  }

  function inject () {
    fetch = sandbox.stub(global, 'fetch').resolves(answer(200, JSON.stringify({ id: '<id@domain>', message: 'Queued. Thank you.' })));
    Mailer = require('../index');
    mailer = new Mailer(domain, key, live);
    mailer.time_interval = time_interval;
  }

  beforeEach(function () {
    sandbox = sinon.createSandbox();
    message = { text: 'test message' };
    inject();
  });

  afterEach(function () {
    sandbox.restore();
  });

  it('leaves https.get as node made it, which mailgun-js replaced for the whole process', function () {
    const original_get = https.get;
    delete require.cache[require.resolve('../index')];
    require('../index');
    expect(https.get).to.equal(original_get);
  });

  it('constructs', function () {
    Object.entries({
      live,
      queued: [],
      timeout: false,
      time_interval,
    }).forEach(([k, v]) => expect(mailer[k]).to.eql(v));
    expect(mailer.client.send).to.be.a('function');
  });

  it('constructs for dev by default', function () {
    mailer = new Mailer();
    expect(mailer.live).to.be.false;
    expect(mailer.client).to.be.undefined; // no client in dev
  });
  
  it('queues', function () {
    mailer.queue(message);
    const message2 = { text: 'test message 2' };
    mailer.queue(message2);
    expect(mailer.queued.length).to.eql(2);
    expect(mailer.queued[0]).to.contain(message2);
    expect(mailer.queued[1]).to.contain(message);
  });

  it('prepares message before queuing', function () {
    mailer.queue(message);
    expect(mailer.queued[0]).to.have.keys([
      'title', 'subject', 'from', 'to', 'text', 'prepared',
    ]);
  });

  it('skips preparing message if already prepared before queuing', function () {
    const title = 'i am prepared';
    message = {
      title,
      subject: 'subject',
      from: 'from',
      to: 'to',
      text: 'text',
      prepared: true,
    };
    mailer.queue(message);
    expect(mailer.queued[0].title).to.eql(title);
  });

  it('skips queuing empty message', function () {
    mailer.queue();
    expect(mailer.queued.length).to.eql(0);
  });

  it('queues and starts timer', async function () {
    await mailer.queue(message);
    expect(this.timeout).to.not.be.false;
  });

  it('sends', async function () {
    await mailer.send(message);
    const [url, request] = fetch.args[0];
    expect(url).to.eql('https://api.mailgun.net/v3/domain/messages');
    expect(request.method).to.eql('POST');
    expect(request.headers.authorization).to.eql(`Basic ${Buffer.from('api:key').toString('base64')}`);
    expect(posted().get('to')).to.eql('admin@funnode.com');
    expect(posted().get('text')).to.eql('test message');
  });

  it('logs what Mailgun answered', async function () {
    const log = sandbox.stub(global.R5.out, 'log');
    await mailer.send(message);
    expect(log).to.have.been.calledWith({ id: '<id@domain>', message: 'Queued. Thank you.' });
  });

  it('prepares message before sending, and leaves our own fields out of what it posts', async function () {
    await mailer.send(message);
    expect([...new Set(posted().keys())].sort()).to.eql(['from', 'html', 'subject', 'text', 'to']);
    expect(posted().get('html')).to.contain('test message');
  });

  it('posts each entry of a list as its own field', async function () {
    message.bcc = ['one@mail.com', 'two@mail.com'];
    await mailer.send(message);
    expect(posted().getAll('bcc')).to.eql(['one@mail.com', 'two@mail.com']);
  });

  it('skips preparing message if already prepared before sending', async function () {
    const title = 'i am prepared';
    message = {
      title,
      subject: 'subject',
      from: 'from',
      to: 'to',
      text: 'text',
      prepared: true,
    };
    const sent = await mailer.send(message);
    expect(sent.title).to.eql(title);
    expect(posted().get('subject')).to.eql('subject');
  });

  it('skips sending empty message', async function () {
    await mailer.send();
    expect(fetch).to.not.have.been.called;
  });

  it('skips sending in dev', async function () {
    mailer = new Mailer(domain, key, false);
    await mailer.send(message);
    expect(fetch).to.not.have.been.called;
  });

  it('logs what Mailgun refused and continues running', async function () {
    const error = sandbox.stub(global.R5.out, 'error');
    fetch.resolves(answer(401, 'Forbidden'));
    const sent = await mailer.send(message);
    expect(sent.text).to.eql('test message');
    expect(error.args[0][0].message).to.eql('Mailgun answered 401: Forbidden');
  });

  it('logs the message Mailgun gives with a refusal', async function () {
    const error = sandbox.stub(global.R5.out, 'error');
    fetch.resolves(answer(400, JSON.stringify({ message: "'to' parameter is missing" })));
    await mailer.send(message);
    expect(error.args[0][0].message).to.eql("Mailgun answered 400: 'to' parameter is missing");
  });

  it('fails to reach Mailgun and continues running', async function () {
    const error = sandbox.stub(global.R5.out, 'error');
    fetch.rejects(new Error('fetch failed'));
    await mailer.send(message);
    expect(error.args[0][0].message).to.eql('fetch failed');
  });

  it('consumes queue', async function () {
    await mailer.queue(message);
    await mailer.queue(message);
    expect(mailer.queued.length).to.eql(2);
    await delay(1);
    expect(mailer.queued.length).to.eql(0);
  });
  
  it('consumes queue with same header', async function () {
    mailer.send = sandbox.stub().resolves();
    await mailer.queue(message);
    const message2 = { text: 'test message 2' };
    await mailer.queue(message2);
    await delay(1);
    expect(mailer.send).to.have.been.calledOnce;
    expect(mailer.send.args[0][0]).to.eql(message);
    expect(mailer.send.args[0][0].text).to.eql('test message<li>test message 2</li>');
  });
  
  it('consumes queue with different headers', async function () {
    mailer.send = sandbox.stub().resolves();
    await mailer.queue(message);
    const message2 = { text: 'test message 2', subject: 'subject' };
    await mailer.queue(message2);
    await delay(1);
    expect(mailer.send).to.have.been.calledTwice;
    expect(mailer.send.args[0][0].text).to.eql('test message');
    expect(mailer.send.args[1][0].text).to.eql('test message 2');
  });

  it('consumes queue with mixed headers', async function () {
    mailer.send = sandbox.stub().resolves();
    await mailer.queue(message);
    await mailer.queue(message);
    const message2 = { text: 'test message 2', subject: 'subject' };
    await mailer.queue(message2);
    await delay(1);
    expect(mailer.send).to.have.been.calledTwice;
    expect(mailer.send.args[0][0].text).to.eql('test message<li>test message</li>');
    expect(mailer.send.args[1][0].text).to.eql('test message 2');
  });

  it('consumes queue with mixed headers in inverse order', async function () {
    mailer.send = sandbox.stub().resolves();
    const message2 = { text: 'test message 2', subject: 'subject' };
    await mailer.queue(message2);
    await mailer.queue(message);
    await mailer.queue(message);
    await delay(1);
    expect(mailer.send).to.have.been.calledTwice;
    expect(mailer.send.args[1][0].text).to.eql('test message<li>test message</li>');
    expect(mailer.send.args[0][0].text).to.eql('test message 2');
  });
});
