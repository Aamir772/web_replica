'use strict';

const express = require('express');
const morgan = require('morgan');
const indexRouter = require('./routes/index');

const app = express();

app.disable('x-powered-by');
if (process.env.NODE_ENV !== 'test') app.use(morgan('combined'));
app.use(express.json({ limit: '64kb' }));
app.use(express.urlencoded({ extended: false, limit: '64kb' }));
app.use(express.static(require('path').join(__dirname, 'public'), { index: false, dotfiles: 'deny' }));
app.use('/', indexRouter);

app.use((req, res) => res.status(404).json({ error: 'Not found.' }));
app.use((error, req, res, next) => {
  console.error('Request failed:', error.message);
  res.status(error.status || 500).json({
    error: process.env.NODE_ENV === 'development' ? error.message : 'Server error. Please check the server logs.'
  });
});

module.exports = app;
